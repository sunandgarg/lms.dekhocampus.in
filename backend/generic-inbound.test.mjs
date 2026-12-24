import test from 'node:test';
import assert from 'node:assert/strict';
import { genericLeadRequest, normalizeGenericLead } from './generic-inbound.mjs';

test('generic lead accepts a body key without archiving it and keeps bearer requests working', () => {
  const original = { api_key: 'dcg_private', name: 'Jane', medium: 'API', campaign: 'External Platform' };
  const simple = genericLeadRequest('', original);
  assert.equal(simple.token, 'dcg_private');
  assert.deepEqual(simple.payload, { name: 'Jane', medium: 'API', campaign: 'External Platform' });
  assert.equal(original.api_key, 'dcg_private');
  assert.equal(genericLeadRequest('Bearer dcg_header', original).token, 'dcg_header');
  assert.equal(genericLeadRequest('', { name: 'Jane' }).token, '');
});

test('generic lead maps nested provider fields and preserves the source', () => {
  const { lead, leadData } = normalizeGenericLead({ lead: {
    contact: { fullName: 'Jane Doe', emailAddress: 'jane@example.com', phone: '+919876543210' },
    campaign: 'Winter Ads', custom_code: 'A1',
  } }, { source_label: 'Paid Ads', field_map: {
    name: 'contact.fullName', email: 'contact.emailAddress', mobile: 'contact.phone',
  } });
  assert.equal(lead.name, 'Jane Doe');
  assert.equal(lead.email, 'jane@example.com');
  assert.equal(lead.mobile, '+919876543210');
  assert.equal(leadData.leadSource, 'Paid Ads');
  assert.equal(leadData.custom_code, 'A1');
});

test('generic lead requires a usable contact and does not copy credentials', () => {
  assert.throws(() => normalizeGenericLead({ name: 'No Contact' }, { source_label: 'API' }), /Email or mobile/);
  const { leadData } = normalizeGenericLead({ phone: '9876543210', api_key: 'private' }, { source_label: 'API' });
  assert.equal(leadData.name, 'Unnamed Lead');
  assert.equal(leadData.api_key, undefined);
});

test('generic lead accepts course of interest and retains campaign detail fields', () => {
  const { lead, extra } = normalizeGenericLead({ email: 'person@example.com',
    course_interest: 'MBA', utm_source: 'dekhocampus', utm_medium: 'meta',
    otp_verified: 'Y', landing_page: '/ad/mba' }, { source_label: 'DekhoCampus', field_map: {} });
  assert.equal(lead.course, 'MBA');
  assert.equal(extra.utm_medium, 'meta');
  assert.equal(extra.otp_verified, 'Y');
  assert.equal(extra.landing_page, '/ad/mba');
});

test('incoming lead keeps the received name while sending a letter-only name', () => {
  const { lead, leadData, extra } = normalizeGenericLead({ name: '123 A!man_45 K.', email: 'person@example.com' },
    { source_label: 'API', field_map: {} });
  assert.equal(lead.name, 'A man K');
  assert.equal(extra.original_name, '123 A!man_45 K.');
  assert.equal(leadData.name, 'A man K');
  assert.equal(leadData.original_name, undefined);
  assert.equal(normalizeGenericLead({ name: '12345', mobile: '9876543210' },
    { source_label: 'API', field_map: {} }).lead.name, 'Student');
});

test('preference revisions reuse the connection-scoped submission and ignore older retries', async () => {
  const { receiveCapturedLead } = await import('./generic-inbound.mjs');
  const stored = { connection_id: 'connection', extra_data: {} };
  let writes = 0;
  const tx = {
    beginTransaction() {}, commit() {}, rollback() {}, release() {},
    async execute(sql, args) {
      if (sql.startsWith('SELECT data')) return [[{ data: stored }]];
      assert.match(sql, /^UPDATE lms_records/);
      const [revision,city,course,campaign] = args;
      Object.assign(stored,{ city, course, campaign });
      Object.assign(stored.extra_data,{ preference_revision:revision, state:args[7] });
      writes++;
    },
  };
  const db = {
    async execute(sql) {
      if (sql.includes('lms_inbound_ids')) return [[{lead_id:'original'}]];
      return [[]];
    },
    async getConnection() { return tx; },
  };
  const apply = (revision, course) => receiveCapturedLead({ db, connection:{id:'connection'},
    payload:{ email:'test@example.com',external_id:'enquiry',preference_revision:revision,
      state:'Uttar Pradesh',city:'Noida',course,source:'DGG27',campaign:'amity_noida1' } });
  assert.equal((await apply(2,'BBA')).lead_id,'original');
  await apply(2,'BBA');
  await apply(3,'MBA');
  await apply(2,'BBA');
  assert.equal(writes,2);
  assert.equal(stored.course,'MBA');
  await assert.rejects(apply(3,'BBA'),{status:409});
});
