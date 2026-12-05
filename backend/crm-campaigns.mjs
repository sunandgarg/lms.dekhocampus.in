import { randomUUID } from 'node:crypto';
import { executeRecords } from './records.mjs';
import { queueSelectedLeads } from './all-leads-push.mjs';

const CAMPAIGNS = 'crm_outreach_campaigns';
const JOBS = 'crm_outreach_jobs';
const PROVIDERS = 'crm_outreach_providers';
const MAX_RECIPIENTS = 1000;
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+[1-9]\d{7,14}$/;
const CHANNELS = ['email', 'sms', 'whatsapp'];
const CAMPAIGN_KINDS = ['marketing', 'omnichannel', 'funnel'];
const EVENT_ALIASES = { opened: 'open', clicked: 'click', bounced: 'bounce', unsubscribed: 'unsubscribe', spam: 'spam_report' };
let workerBusy = false;

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function text(value, limit) { return typeof value === 'string' ? value.trim().slice(0, limit) : ''; }
function toSqlDate(iso) { return iso.replace('T', ' ').slice(0, 23); }
function parseDate(value) {
  const date = new Date(value);
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(+date)) fail('Enter a valid send date and time');
  return date.toISOString();
}

export function normalizeCampaign(input) {
  const name = text(input.name, 150);
  if (!name || !CAMPAIGN_KINDS.includes(input.kind)) fail('Enter a campaign name');
  const startAt = input.scheduled_at ? parseDate(input.scheduled_at) : null;
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 2) fail('Choose one or two campaign steps');
  const steps = input.steps.map((step, index) => {
    if (!step || !CHANNELS.includes(step.channel)) fail('Choose a supported channel');
    const delayHours = index ? Number(step.delayHours) : 0;
    const condition = index ? step.condition || 'always' : 'always';
    if (!Number.isInteger(delayHours) || delayHours < (index ? 1 : 0) || delayHours > 720) fail('Follow-up delay must be between 1 and 720 hours');
    if (!['always', 'open', 'click'].includes(condition) || (condition !== 'always' && input.steps[0]?.channel !== 'email')) fail('Email engagement requires an email as the first step');
    const subject = text(step.subject, 200);
    const message = text(step.message, step.channel === 'sms' ? 1200 : 30000);
    const link = text(step.link, 2048);
    if (link && !validHttps(link)) fail('Enter a valid HTTPS link');
    const template = text(step.template, 512);
    const language = text(step.language, 12);
    if (step.channel === 'whatsapp') {
      if (!/^[a-z0-9_]+$/.test(template) || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)) fail('Enter an approved WhatsApp template name and language');
    } else if (!message || (step.channel === 'email' && !subject)) fail('Enter the message and email subject');
    return { channel: step.channel, delayHours, condition, subject, message, link, template, language };
  });
  if (!Array.isArray(input.recipients) || !input.recipients.length || input.recipients.length > MAX_RECIPIENTS) fail(`Import between 1 and ${MAX_RECIPIENTS.toLocaleString('en-US')} recipients per campaign`);
  let excluded = 0;
  const seen = steps.map(() => new Set());
  const recipients = [];
  for (const row of input.recipients) {
    if (!row || typeof row !== 'object') { excluded++; continue; }
    const email = text(row.email, 254).toLowerCase();
    const mobile = text(row.mobile, 32).replace(/[\s().-]/g, '');
    const contact = { name: text(row.name, 255), email, mobile };
    const eligible = steps.map(({ channel }, position) => {
      const address = channel === 'email' ? email : mobile;
      return row[`${channel}_opt_in`] === true && (channel === 'email' ? EMAIL : PHONE).test(address) && !seen[position].has(address);
    });
    if (!eligible[0]) { excluded++; continue; }
    steps.forEach(({ channel }, index) => { if (eligible[index]) seen[index].add(channel === 'email' ? email : mobile); });
    recipients.push({ ...contact, eligible, email_opt_in: row.email_opt_in === true,
      sms_opt_in: row.sms_opt_in === true, whatsapp_opt_in: row.whatsapp_opt_in === true,
      university_share_opt_in: row.university_share_opt_in === true });
  }
  if (!recipients.length) fail('No unique recipients with a valid address and recorded opt-in for the first step');
  return { name, kind: input.kind, startAt, steps, recipients, excluded };
}

function validHttps(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }
  catch { return false; }
}

async function providerConfig(db) {
  const [{ data: email }, { data: integrations }, [saved]] = await Promise.all([
    executeRecords(db, { table: 'email_api_settings', select: 'api_key,default_from_email,default_from_name,webhook_key,webhook_events', limit: 1, single: true }),
    executeRecords(db, { table: 'marketing_integrations', select: 'provider,type,configuration', filters: [{ field: 'status', op: 'eq', value: 'connected' }], order: [{ field: 'is_primary', ascending: false }], limit: 100 }),
    db.execute('SELECT id, data FROM lms_records WHERE collection = ?', [PROVIDERS]),
  ]);
  const whatsapp = saved.find((item) => item.id === 'whatsapp')?.data || integrations.find((item) => item.type === 'whatsapp' && item.provider === 'meta')?.configuration;
  const twilio = integrations.find((item) => item.type === 'sms' && item.provider === 'twilio')?.configuration;
  const accountSid = process.env.CRM_TWILIO_ACCOUNT_SID || twilio?.api_key;
  const authToken = process.env.CRM_TWILIO_AUTH_TOKEN || twilio?.api_secret;
  const sender = process.env.CRM_TWILIO_SENDER || twilio?.sender_id;
  return {
    email: email?.api_key && EMAIL.test(email.default_from_email || '') ? email : null,
    sms: saved.find((item) => item.id === 'sms')?.data ||
      (/^AC[0-9a-f]{32}$/i.test(accountSid || '') && authToken && sender ? { accountSid, authToken, sender } : null),
    whatsapp: /^\d{5,30}$/.test(whatsapp?.phone_number_id || '') && whatsapp?.access_token ? whatsapp : null,
  };
}

export function campaignMessage(job, config) {
  const { step, contact } = job;
  const personalize = (value) => value.replace(/\{\{\s*name\s*\}\}/gi, contact.name || 'there');
  if (step.channel === 'email') {
    const escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
    const link = step.link ? `<p><a href="${escapeHtml(step.link)}">Learn more</a></p>` : '';
    const html = escapeHtml(personalize(step.message)).replace(/\n/g, '<br>') + link + '<p>[%UNSUB%]</p>';
    return ['https://emailapi.netcorecloud.net/v6/mail/send', { Authorization: `Bearer ${config.api_key}`, 'Content-Type': 'application/json' }, JSON.stringify({
      from: { email: config.default_from_email, name: config.default_from_name || 'DekhoCampus' },
      subject: personalize(step.subject), content: [{ type: 'html', value: html }],
      personalizations: [{ to: [{ email: contact.email, name: contact.name || undefined }], token_to: job.id }],
      tags: [`crm-${job.batch_id}`],
      tracking_settings: { click_tracking: { enable: true }, open_tracking: { enable: true }, subscription_tracking: { enable: true } },
    })];
  }
  if (step.channel === 'sms') {
    return [`https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`, {
      Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded',
    }, new URLSearchParams({ To: contact.mobile, Body: personalize(step.message) + (step.link ? ` ${step.link}` : ''),
      ...(/^MG[0-9a-f]{32}$/i.test(config.sender) ? { MessagingServiceSid: config.sender } : { From: config.sender }) })];
  }
  return [`https://graph.facebook.com/v27.0/${config.phone_number_id}/messages`, {
    Authorization: `Bearer ${config.access_token}`, 'Content-Type': 'application/json',
  }, JSON.stringify({ messaging_product: 'whatsapp', to: contact.mobile.slice(1), type: 'template',
    template: { name: step.template, language: { code: step.language } } })];
}

async function inTransaction(db, action) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await action(connection);
    await connection.commit();
    return result;
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

async function campaignRecord(db, id, lock = false) {
  if (!ID.test(String(id))) fail('Invalid campaign identifier');
  const [rows] = await db.execute(`SELECT data FROM lms_records WHERE collection = ? AND id = ?${lock ? ' FOR UPDATE' : ''}`, [CAMPAIGNS, id]);
  if (!rows.length) fail('Campaign not found', 404);
  return rows[0].data;
}

async function insert(db, table, id, data) {
  await db.execute('INSERT INTO lms_records (collection,id,data) VALUES (?,?,?)', [table, id, JSON.stringify(data)]);
}

async function changeStatus(db, table, id, status) {
  await db.execute("UPDATE lms_records SET data = JSON_SET(data,'$.status',?) WHERE collection = ? AND id = ?", [status, table, id]);
}

function presentCampaign(campaign, counts, events) {
  const { recipients: _recipients, ...visible } = campaign;
  const summary = counts[campaign.id] || {};
  const pending = (summary.queued || 0) + (summary.awaiting || 0) + (summary.processing || 0);
  const status = campaign.status === 'running' && !pending ? 'completed' : campaign.status;
  return { ...visible, status, counts: summary, events: events[campaign.id] || {} };
}

async function eligibleHandoff(db, id) {
  const [engaged] = await db.execute(`SELECT DISTINCT j.id, j.data FROM lms_records j JOIN lms_records e
    ON e.collection = 'email_events' AND (JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_data."X-APIHEADER"')) = j.id
      OR JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_data.MESSAGEID')) = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(j.data,'$.provider_id')), ''))
    WHERE j.collection = ? AND j.record_batch_id = ? AND j.record_status = 'accepted'
      AND JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_type')) IN ('click','clicked')`, [JOBS, id]);
  const contacts = new Map();
  for (const { data: job } of engaged) {
    const { email, mobile, university_share_opt_in: canShare } = job.contact;
    if (!EMAIL.test(email) || !PHONE.test(mobile) || canShare !== true) continue;
    contacts.set(`${email}|${mobile}`, { email });
  }
  if (!contacts.size) return { leads: [], eligible: 0 };
  const emails = [...new Set([...contacts.values()].map((contact) => contact.email))];
  const [possible] = await db.execute(`SELECT id, record_email AS email, record_mobile AS mobile FROM lms_records
    WHERE collection = 'inbound_leads' AND record_email IN (${emails.map(() => '?').join(',')})
      AND NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data,'$.deleted_at')), 'null') IS NULL
    ORDER BY created_at DESC`, emails);
  const matches = new Map();
  for (const { id: leadId, email, mobile } of possible) {
    const digits = String(mobile || '').replace(/\D/g, '');
    const normalized = /^[6-9]\d{9}$/.test(digits) ? `+91${digits}`
      : /^0[6-9]\d{9}$/.test(digits) ? `+91${digits.slice(1)}` : `+${digits}`;
    const key = `${email.toLowerCase()}|${normalized}`;
    if (contacts.has(key) && !matches.has(key)) matches.set(key, leadId);
  }
  return { leads: [...matches.values()].slice(0, 100), eligible: contacts.size, matched: matches.size };
}

async function loadCampaigns(db, input) {
  const [rows] = await db.execute(`SELECT data FROM lms_records WHERE collection = ?
    ORDER BY created_at DESC LIMIT 100`, [CAMPAIGNS]);
  const rowsData = rows.map(({ data }) => data);
  const ids = rowsData.map(({ id }) => id);
  const counts = {};
  const events = {};
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const [stats] = await db.execute(`SELECT record_batch_id AS campaign,record_status AS status,COUNT(*) AS n
      FROM lms_records WHERE collection = ? AND record_batch_id IN (${marks}) GROUP BY record_batch_id,record_status`, [JOBS, ...ids]);
    for (const { campaign, status, n } of stats) (counts[campaign] ||= {})[status] = Number(n);
    const [eventRows] = await db.execute(`SELECT j.record_batch_id AS campaign,
      JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_type')) AS event,
      COUNT(DISTINCT j.id) AS n FROM lms_records j JOIN lms_records e
      ON e.collection = 'email_events' AND (JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_data."X-APIHEADER"')) = j.id
        OR JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.event_data.MESSAGEID')) = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(j.data,'$.provider_id')), ''))
      WHERE j.collection = ? AND j.record_batch_id IN (${marks}) GROUP BY campaign,event`, [JOBS, ...ids]);
    for (const { campaign, event, n } of eventRows) (events[campaign] ||= {})[EVENT_ALIASES[event] || event] = Number(n);
  }
  const result = { campaigns: rowsData.map((row) => presentCampaign(row, counts, events)) };
  if (input.id) {
    const campaign = await campaignRecord(db, input.id);
    const [jobs] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND record_batch_id = ? ORDER BY created_at LIMIT 2000', [JOBS, campaign.id]);
    result.campaign = presentCampaign(campaign, counts, events);
    result.recipients = campaign.status === 'draft' ? campaign.recipients : undefined;
    result.handoff = campaign.kind === 'funnel' && campaign.status !== 'draft'
      ? await eligibleHandoff(db, campaign.id) : undefined;
    result.outcomes = jobs.map(({ data: job }) => ({ id: job.id, recipient: job.step.channel === 'email' ? job.contact.email : job.contact.mobile,
      step: job.index + 1, status: job.status, error: job.error || '', provider_id: job.provider_id || '' }));
  }
  const config = await providerConfig(db);
  result.providers = { email: !!config.email, email_tracking: !!config.email?.webhook_key, sms: !!config.sms, whatsapp: !!config.whatsapp };
  return result;
}

export async function crmCampaigns(db, user, input, method = 'POST') {
  if (!['admin', 'super_admin'].includes(user?.role)) fail('CRM campaign access requires an administrator', 403);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid campaign request');
  if (method === 'GET') return loadCampaigns(db, input);
  if (input.action === 'handoff') {
    const campaign = await campaignRecord(db, input.id);
    if (campaign.kind !== 'funnel' || campaign.status === 'draft') fail('Only launched funnel campaigns can hand off leads');
    const { leads } = await eligibleHandoff(db, campaign.id);
    const leadIds = Array.isArray(input.lead_ids) ? [...new Set(input.lead_ids)] : [];
    if (!leadIds.length || leadIds.some(id => !leads.includes(id))) fail('Choose eligible leads from this campaign');
    return queueSelectedLeads(db, user, { lead_ids: leadIds, university_ids: [input.university_id] });
  }
  if (input.action === 'configure') {
    const channel = input.channel;
    let config, url, authorization;
    if (channel === 'sms') {
      config = { accountSid: text(input.accountSid, 34), authToken: text(input.authToken, 255), sender: text(input.sender, 40) };
      if (!/^AC[0-9a-f]{32}$/i.test(config.accountSid) || !config.authToken ||
          !(PHONE.test(config.sender) || /^MG[0-9a-f]{32}$/i.test(config.sender))) fail('Enter a Twilio account SID, auth token, and sender number or Messaging Service SID');
      url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}.json`;
      authorization = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`;
    } else if (channel === 'whatsapp') {
      config = { phone_number_id: text(input.phone_number_id, 30), access_token: text(input.access_token, 2048) };
      if (!/^\d{5,30}$/.test(config.phone_number_id) || !config.access_token) fail('Enter a Meta phone number ID and access token');
      url = `https://graph.facebook.com/v27.0/${config.phone_number_id}?fields=id,display_phone_number`;
      authorization = `Bearer ${config.access_token}`;
    } else fail('Choose an SMS or WhatsApp provider');
    let response;
    try { response = await fetch(url, { headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(10_000) }); }
    catch { fail('The provider could not be reached. Try again.', 502); }
    if (!response.ok) fail('Provider verification failed. Check the credentials and account permissions.', 422);
    await db.execute('INSERT INTO lms_records (collection,id,data) VALUES (?,?,?) ON DUPLICATE KEY UPDATE data = VALUES(data)',
      [PROVIDERS, channel, JSON.stringify(config)]);
    return { configured: true };
  }
  if (input.action === 'save') {
    const normalized = normalizeCampaign(input);
    return inTransaction(db, async (connection) => {
      const existing = input.id ? await campaignRecord(connection, input.id, true) : null;
      if (existing && existing.status !== 'draft') fail('Only drafts can be edited', 409);
      const id = existing?.id || randomUUID();
      const campaign = { ...normalized, id, status: 'draft', recipient_count: normalized.recipients.length,
        created_at: existing?.created_at || new Date().toISOString(), created_by: existing?.created_by || user.id };
      if (existing) await connection.execute('UPDATE lms_records SET data = ? WHERE collection = ? AND id = ?', [JSON.stringify(campaign), CAMPAIGNS, id]);
      else await insert(connection, CAMPAIGNS, id, campaign);
      return { id };
    });
  }
  if (input.action === 'launch') {
    const config = await providerConfig(db);
    return inTransaction(db, async (connection) => {
      const campaign = await campaignRecord(connection, input.id, true);
      if (campaign.status !== 'draft') fail('This campaign has already started', 409);
      for (const step of campaign.steps) {
        if (!config[step.channel]) fail(`Configure the ${step.channel} provider before launching`, 409);
        if (step.condition !== 'always' && (!config.email?.webhook_key ||
            (Object.keys(config.email.webhook_events || {}).length && !config.email.webhook_events[step.condition]))) {
          fail('Enable the selected email engagement event in provider settings before launching', 409);
        }
      }
      const now = new Date().toISOString();
      const due = campaign.startAt && campaign.startAt > now ? campaign.startAt : now;
      for (const { eligible, ...contact } of campaign.recipients) {
        let parent;
        for (const [index, step] of campaign.steps.entries()) {
          if (!eligible[index]) continue;
          const id = randomUUID();
          await insert(connection, JOBS, id, { id, batch_id: campaign.id, contact, step, index, parent, due, status: index ? 'awaiting' : 'queued' });
          parent = id;
        }
      }
      await changeStatus(connection, CAMPAIGNS, campaign.id, 'running');
      return { id: campaign.id, scheduled: due > now, count: campaign.recipient_count };
    });
  }
  if (['pause', 'resume', 'cancel'].includes(input.action)) {
    return inTransaction(db, async (connection) => {
      const campaign = await campaignRecord(connection, input.id, true);
      if (input.action === 'pause' && campaign.status === 'running') await changeStatus(connection, CAMPAIGNS, campaign.id, 'paused');
      else if (input.action === 'resume' && campaign.status === 'paused') await changeStatus(connection, CAMPAIGNS, campaign.id, 'running');
      else if (input.action === 'cancel' && ['running', 'paused'].includes(campaign.status)) await changeStatus(connection, CAMPAIGNS, campaign.id, 'cancelled');
      else fail('This campaign cannot be changed right now', 409);
      return { id: campaign.id };
    });
  }
  fail('Unknown campaign action');
}

async function claimJob(db) {
  return inTransaction(db, async (connection) => {
    const [rows] = await connection.execute(`SELECT j.data FROM lms_records j JOIN lms_records c
      ON c.collection = ? AND c.id = j.record_batch_id AND c.record_status = 'running'
      WHERE j.collection = ? AND j.record_status = 'queued'
        AND JSON_UNQUOTE(JSON_EXTRACT(j.data,'$.due')) <= ?
      ORDER BY j.created_at LIMIT 1 FOR UPDATE`, [CAMPAIGNS, JOBS, new Date().toISOString()]);
    const job = rows[0]?.data;
    if (job) await changeStatus(connection, JOBS, job.id, 'processing');
    return job;
  });
}

async function deliver(db, job) {
  const { channel, condition } = job.step;
  if (condition !== 'always') {
    const aliases = condition === 'open' ? ['open', 'opened', 'click', 'clicked'] : ['click', 'clicked'];
    const [events] = await db.execute(`SELECT id FROM lms_records WHERE collection = 'email_events'
      AND (JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_data."X-APIHEADER"')) = ? OR
        (? != '' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_data.MESSAGEID')) = ?))
      AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_type')) IN (${aliases.map(() => '?').join(',')}) LIMIT 1`,
      [job.parent, job.parent_provider_id || '', job.parent_provider_id || '', ...aliases]);
    if (!events.length) return { status: 'skipped', error: `No ${condition} event within the waiting period` };
  }
  if (channel === 'email') {
    const [blocked] = await db.execute(`SELECT id FROM lms_records WHERE
      (collection = 'smtp_suppression_list' AND record_email = ?) OR
      (collection = 'email_events' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.recipient_email')) = ?
       AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_type')) IN ('unsubscribe','unsubscribed','spam','spam_report','bounced')) LIMIT 1`, [job.contact.email, job.contact.email]);
    if (blocked.length) return { status: 'skipped', error: 'Recipient is on the email suppression list' };
  }
  const config = (await providerConfig(db))[channel];
  if (!config) return { status: 'failed', error: 'Provider setup is incomplete' };
  const [url, headers, body] = campaignMessage(job, config);
  let response;
  try { response = await fetch(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(15_000) }); }
  catch { return { status: 'review', error: 'Provider response was interrupted. Verify delivery in the provider account before resending.' }; }
  const data = await response.json().catch(() => null);
  if (response.status >= 500) return { status: 'review', error: `Provider returned HTTP ${response.status}. Verify delivery before resending.` };
  if (!response.ok || data?.status === 'error' || data?.error || data?.status === 'failed') return { status: 'failed', error: `Provider rejected this message (HTTP ${response.status})` };
  const providerId = data?.message_id || data?.data?.message_id || data?.sid || data?.messages?.[0]?.id;
  if (!data || (!providerId && data.status !== 'success')) return { status: 'review', error: 'Provider acceptance could not be verified' };
  return { status: 'accepted', provider_id: text(providerId, 255) };
}

async function finishJob(db, job, outcome) {
  await inTransaction(db, async (connection) => {
    await connection.execute('UPDATE lms_records SET data = ? WHERE collection = ? AND id = ? AND record_status = ?',
      [JSON.stringify({ ...job, ...outcome }), JOBS, job.id, 'processing']);
    const [children] = await connection.execute(`SELECT data FROM lms_records WHERE collection = ? AND record_batch_id = ?
      AND record_status = 'awaiting' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.parent')) = ? FOR UPDATE`, [JOBS, job.batch_id, job.id]);
    for (const { data: child } of children) {
      const due = new Date(Date.now() + child.step.delayHours * 3600_000).toISOString();
      const next = outcome.status === 'accepted' ? { status: 'queued', due, parent_provider_id: outcome.provider_id || '' } : { status: 'skipped', error: 'First step was not accepted' };
      await connection.execute('UPDATE lms_records SET data = ? WHERE collection = ? AND id = ?', [JSON.stringify({ ...child, ...next }), JOBS, child.id]);
    }
  });
}

export async function tickCrmCampaigns(db) {
  if (workerBusy) return;
  workerBusy = true;
  try {
    const cutoff = toSqlDate(new Date(Date.now() - 30 * 60_000).toISOString());
    const [stale] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND record_status = ? AND updated_at < ? LIMIT 10', [JOBS, 'processing', cutoff]);
    for (const { data: job } of stale) await finishJob(db, job, { status: 'review', error: 'Processing stopped before provider acceptance was recorded' });
    for (let i = 0; i < 5; i++) {
      const job = await claimJob(db);
      if (!job) return;
      await finishJob(db, job, await deliver(db, job));
    }
  } finally { workerBusy = false; }
}
