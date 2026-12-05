import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignMessage, crmCampaigns, normalizeCampaign } from './crm-campaigns.mjs';
import { receiveEmailEvents } from './email-webhook.mjs';

const primary = { channel: 'email', message: 'Hello {{name}}', subject: 'Admissions open' };
const followUp = { channel: 'whatsapp', template: 'admission_follow_up', language: 'en', delayHours: 24, condition: 'click' };
const row = { name: 'Prospect', email: 'FIRST@EXAMPLE.TEST', mobile: '+919876543210', email_opt_in: true };
const input = { name: 'Admissions', kind: 'funnel', steps: [primary, followUp], recipients: [row] };

test('campaign filters invalid contacts, requires channel consent and deduplicates recipients', () => {
  const result = normalizeCampaign({ ...input, recipients: [row, { ...row, email: 'first@example.test' },
    { ...row, email: 'second@example.test', email_opt_in: 'yes' },
    { ...row, email: 'third@example.test', whatsapp_opt_in: true },
    { ...row, email: 'fourth@example.test', whatsapp_opt_in: true }] });
  assert.equal(result.excluded, 2);
  assert.deepEqual(result.recipients.map(({ email, eligible }) => [email, eligible]), [
    ['first@example.test', [true, false]], ['third@example.test', [true, true]], ['fourth@example.test', [true, false]],
  ]);
});

test('invalid scheduling, unsafe links, and engagement conditions are rejected', () => {
  assert.throws(() => normalizeCampaign({ ...input, scheduled_at: 'no date' }), /valid send date/);
  assert.throws(() => normalizeCampaign({ ...input, steps: [{ ...primary, link: 'javascript:alert(1)' }] }), /HTTPS/);
  assert.throws(() => normalizeCampaign({ ...input, steps: [{ ...primary, channel: 'sms' }, followUp] }), /requires an email/);
});

test('provider requests personalize safely and pass a correlation token to Netcore', () => {
  const common = { id: 'job-id', batch_id: 'campaign-id', contact: { ...row, name: '<student>' } };
  const [emailUrl, , rawEmail] = campaignMessage({ ...common, step: { ...primary, link: 'https://example.test/info' } }, { api_key: 'fake', default_from_email: 'school@example.test' });
  assert.match(emailUrl, /^https:\/\/emailapi.netcorecloud.net\/v6/);
  const email = JSON.parse(rawEmail);
  assert.equal(email.personalizations[0].token_to, common.id);
  assert.match(email.content[0].value, /&lt;student&gt;/);
  assert.match(email.content[0].value, /href="https:\/\/example.test\/info"/);
  assert.equal(email.tracking_settings.click_tracking.enable, true);
  const [, , sms] = campaignMessage({ ...common, step: { ...primary, channel: 'sms' } }, { accountSid: 'AC_fake', authToken: 'fake', sender: '+12345678901' });
  assert.equal(sms.get('To'), row.mobile);
  assert.equal(sms.get('Body'), 'Hello <student>');
  const [, , rawWhatsApp] = campaignMessage({ ...common, step: followUp }, { phone_number_id: '12345', access_token: 'fake' });
  assert.deepEqual(JSON.parse(rawWhatsApp).template, { name: followUp.template, language: { code: 'en' } });
});

test('operations users cannot manage campaign data or delivery', async () => {
  await assert.rejects(crmCampaigns(null, { role: 'user' }, {}, 'GET'), { status: 403 });
  await assert.rejects(crmCampaigns(null, { role: 'user' }, { action: 'launch' }), { status: 403 });
});

test('Netcore engagement tagged by the CRM is normalized without changing old ingestion', async () => {
  const writes = [];
  const db = { execute: async (sql, args) => {
    if (sql.startsWith('SELECT')) return [[{ data: { webhook_key: 'test webhook', webhook_events: { open: true } } }]];
    writes.push(JSON.parse(args[2]));
    return [{ affectedRows: 1 }];
  } };
  const campaignId = '27b22640-4ef1-4ee6-a275-b315de3caf0b';
  const received = await receiveEmailEvents(db, 'test webhook', [
    { EMAIL: 'student@example.test', EVENT: 'opened', TAGS: `crm-${campaignId}`, TIMESTAMP: 1764152142012, MESSAGEID: 'mid', 'X-APIHEADER': 'job-id' },
    { EMAIL: 'student2@example.test', event: 'open', campaign_id: 'earlier-campaign-id', timestamp: 1764152142 },
  ]);
  assert.equal(received.processed, 2);
  assert.equal(writes[0].campaign_id, campaignId);
  assert.equal(writes[0].received_at, new Date(1764152142012).toISOString());
  assert.equal(writes[0].event_type, 'open');
  assert.equal(writes[1].campaign_id, 'earlier-campaign-id');
});
