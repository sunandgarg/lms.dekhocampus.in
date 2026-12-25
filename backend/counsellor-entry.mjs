import { markTestLead } from './test-leads.mjs';
import { runProntoBulk } from './pronto-bulk.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { executeRecords } from './records.mjs';
import { queueSelectedLeads } from './all-leads-push.mjs';
import { isAdmin, partnerResponseSummary } from './access.mjs';
import { summarizeProntoHistory } from './pronto-history.mjs';

const UUID = /^[0-9a-f-]{36}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SETTINGS_ID = '00000000-0000-4000-8000-000000000123';
function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }
const digits = (value) => String(value || '').replace(/\D/g, '').slice(-10);

function contact(input) {
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  const email = String(input.email || '').trim().toLowerCase();
  const mobile = digits(input.mobile);
  if (name.length < 2 || name.length > 150 || !/[\p{L}]/u.test(name)) bad('Enter the student’s name');
  if (!EMAIL.test(email) || email.length > 254) bad('Enter a valid email');
  if (mobile.length !== 10) bad('Enter a 10-digit mobile number');
  return { name, email, mobile };
}

async function findContact(db, { email, mobile }) {
  const [rows] = await db.execute("SELECT id,data FROM lms_records WHERE collection = 'inbound_leads' AND record_email = ? AND JSON_EXTRACT(data, '$.deleted_at') IS NULL ORDER BY created_at DESC LIMIT 100", [email]);
  if (rows.length === 100) bad('This email has too many records to check. Ask your admin to review it', 409);
  const matches = rows.filter((row) => digits(row.data.mobile) === mobile);
  const exact = matches.find(row => !['Counsellor entry','Pronto'].includes(row.data.connection_name)) || matches[0];
  return exact ? { kind: 'exact', row: exact } : rows.length ? { kind: 'email_conflict' } : null;
}

async function ownLead(db, user, leadId) {
  if (!UUID.test(leadId || '')) bad('Invalid lead');
  const [privateRows] = await db.execute("SELECT id,data FROM lms_records WHERE collection='pronto_contacts' AND id=?", [leadId]);
  if (privateRows.length) {
    if (privateRows[0].data.user_id !== user.id) bad('This Pronto entry belongs to another user', 403);
    return privateRows[0];
  }
  const [rows] = await db.execute("SELECT l.id,l.data,w.data AS work FROM lms_records l LEFT JOIN lms_records w ON w.collection = 'counsellor_work' AND w.id = l.id WHERE l.collection = 'inbound_leads' AND l.id = ? AND JSON_EXTRACT(l.data, '$.deleted_at') IS NULL", [leadId]);
  const row = rows[0];
  if (!row || row.work?.assigned_to !== user.id) bad('This lead is not assigned to you', 403);
  return row;
}

async function tracking(db) {
  const [rows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'app_settings' AND id = ?", [SETTINGS_ID]);
  let value = rows[0]?.data?.value || {};
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = {}; } }
  return { source: String(value.source || 'Counsellor'), medium: String(value.medium || 'Counsellor'), university_ids: Array.isArray(value.university_ids) ? value.university_ids.filter(id => UUID.test(id)) : [] };
}

export async function counsellorEntry(db, user, input = {}) {
  if(input.action==='bulk_send')return runProntoBulk(input,row=>counsellorEntry(db,user,row));
  if(input.action==='bulk_results'){
    if(!Array.isArray(input.rows)||input.rows.length>100)bad('Choose up to 100 students');
    const rows=[];
    for(let index=0;index<input.rows.length;index++)try{rows.push({index,...await counsellorEntry(db,user,{action:'results',lead_id:input.rows[index]?.lead_id,batch_ids:input.rows[index]?.batch_ids})});}catch{rows.push({index,error:'Could not read this student’s results'});}
    return {rows};
  }
  if (input.action === 'add_link') {
    if (!isAdmin(user)) bad('Only admins can add college links', 403);
    const name = String(input.name || '').trim();
    const url = String(input.url || '').trim();
    if (!name || name.length > 150 || url.length > 2048) bad('Enter a college name and valid URL');
    let parsed;
    try { parsed = new URL(url); } catch { bad('Enter a valid URL starting with https://'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) bad('Use an HTTP or HTTPS link without login credentials');
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const id = '00000000-0000-4000-8000-000000000124';
      await conn.execute("INSERT IGNORE INTO lms_records(collection,id,data) VALUES ('app_settings',?,?)", [id, JSON.stringify({ key: 'pronto_college_links', value: [] })]);
      const [rows] = await conn.execute("SELECT data FROM lms_records WHERE collection='app_settings' AND id=? FOR UPDATE", [id]);
      const links = Array.isArray(rows[0]?.data?.value) ? rows[0].data.value : [];
      if (links.some(link => link.name.toLowerCase() === name.toLowerCase())) bad('A link with this college name already exists', 409);
      links.push({ name, url });
      await conn.execute("UPDATE lms_records SET data=? WHERE collection='app_settings' AND id=?", [JSON.stringify({ key: 'pronto_college_links', value: links, updated_at: new Date().toISOString(), updated_by: user.id }), id]);
      await conn.commit(); return { college_links: links };
    } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
  }
  if (input.action === 'settings') {
    if (!isAdmin(user)) bad('Only admins can change tracking defaults', 403);
    const source = String(input.source || '').trim();
    const medium = String(input.medium || '').trim();
    if (!source || !medium || source.length > 80 || medium.length > 80) bad('Enter a source and medium under 80 characters');
    const previous = await tracking(db);
    const university_ids = input.university_ids === undefined ? previous.university_ids : input.university_ids;
    if (!Array.isArray(university_ids) || university_ids.some(id => !UUID.test(id))) bad('Invalid university selection');
    const value = { source, medium, university_ids: [...new Set(university_ids)] };
    await db.execute("INSERT INTO lms_records (collection,id,data) VALUES ('app_settings',?,?) ON DUPLICATE KEY UPDATE data = VALUES(data)", [SETTINGS_ID, JSON.stringify({ key: 'counsellor_entry_tracking', value, updated_at: new Date().toISOString() })]);
    return { tracking: value };
  }
  if (input.action === 'options') {
    const { data } = await executeRecords(db, { table: 'universities', select: 'id,name,status,utm_link', limit: 1000 });
    const config = await tracking(db);
    const [linkRows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'app_settings' AND id = ?", ['00000000-0000-4000-8000-000000000124']);
    const college_links = Array.isArray(linkRows[0]?.data?.value) ? linkRows[0].data.value : [];
    return { college_links, tracking: isAdmin(user) ? config : undefined, universities: data.filter(row => isAdmin(user) || config.university_ids.includes(row.id)).filter((row) => String(row.status || '').toLowerCase() === 'active' || String(row.status || '').toLowerCase() === 'live')
      .map(({ id, name, utm_link }) => ({ id, name, utm_link: /^https?:\/\//i.test(utm_link || '') ? utm_link : '' }))
      .sort((a, b) => a.name.localeCompare(b.name)) };
  }
  if (input.action === 'lookup') {
    const value = contact(input);
    const match = await findContact(db, value);
    if (!match) return { found: false, status: 'New student' };
    if (match.kind === 'email_conflict') return { found: true, status: 'This email is already in the LMS with a different mobile. Check the details or ask your admin to review it.' };
    const assigned = (await db.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [match.row.id]))[0][0]?.data?.assigned_to === user.id;
    return { found: true, status: assigned ? 'Already in LMS · assigned to you' : 'Already in LMS · ask your admin to assign this lead', lead_id: assigned ? match.row.id : undefined };
  }
  if (input.action === 'results') {
    const lead = await ownLead(db, user, input.lead_id);
    const batchIds = (Array.isArray(input.batch_ids) ? input.batch_ids : []).filter((id) => UUID.test(id) && lead.data.batch_ids?.includes(id)).slice(0, 10);
    if (!batchIds.length) return { results: [] };
    const marks = batchIds.map(() => '?').join(',');
    const [rows] = await db.execute(`SELECT b.id,b.data,u.data AS university,l.data AS attempt FROM lms_records b LEFT JOIN lms_records u ON u.collection = 'universities' AND u.id = JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.university_id')) LEFT JOIN lms_records l ON l.collection = 'leads' AND l.record_batch_id = b.id WHERE b.collection = 'upload_batches' AND b.id IN (${marks}) ORDER BY l.created_at DESC`, batchIds);
    return { results: [...new Map(rows.reverse().map((row) => [row.id, {
      batch_id: row.id, university_id: row.data?.university_id, university: row.university?.name || 'University',
      status: row.attempt?.status || (row.data?.status === 'completed' ? 'Needs review' : row.data?.status) || 'Pending',
      message: partnerResponseSummary(row.attempt?.api_response || row.data?.error_message || ''),
      occurred_at: row.attempt?.created_at || row.data?.completed_at || null, origin: 'Pronto',
    }])).values()] };
  }
  if (input.action !== 'send') bad('Unknown counsellor action');
  const value = contact(input);
  if (!Array.isArray(input.university_ids)) bad('Choose 1 to 10 universities');
  const universityIds = [...new Set(input.university_ids)];
  if (!universityIds.length || universityIds.length > 10 || universityIds.some((id) => !UUID.test(id))) bad('Choose 1 to 10 universities');
  const config = await tracking(db);
  if (!isAdmin(user) && universityIds.some(id => !config.university_ids.includes(id))) bad('This university is not enabled for Pronto. Contact your admin', 403);
  const { data: destinations } = await executeRecords(db, { table: 'universities', select: 'id,status', filters: [{ field: 'id', op: 'in', value: universityIds }], limit: universityIds.length });
  if (destinations.length !== universityIds.length || destinations.some((row) => !['active', 'live'].includes(String(row.status || '').toLowerCase()))) bad('A selected university is unavailable', 409);
  const [history] = await db.execute(`SELECT l.data,l.created_at,b.data AS batch FROM lms_records l LEFT JOIN lms_records b ON b.collection = 'upload_batches' AND b.id = l.record_batch_id WHERE l.collection = 'leads' AND l.record_email = ? AND l.record_university_id IN (${universityIds.map(() => '?').join(',')}) ORDER BY l.created_at DESC LIMIT 1001`, [value.email, ...universityIds]);
  if (history.length > 1000) bad('Too much delivery history to check safely. Please contact your admin', 409);
  const matchingHistory = history.filter(row => digits(row.data.mobile) === value.mobile);
  const previous_results = summarizeProntoHistory(universityIds, matchingHistory);
  if (matchingHistory.length && !input.confirm_failed) {
    return { review_required: true, previous_results, batch_ids: [], queued: 0, already_delivered: previous_results.filter(row => ['success', 'duplicate'].includes(String(row.status).toLowerCase())).length, in_progress_or_review: 0, by_university: {} };
  }
  const { source, medium } = await tracking(db);
  const campaign = isAdmin(user) ? String(input.campaign || '').trim() : '';
  if (campaign.length > 100) bad('Tracking label is too long');
  const lockName = `counsellor:${createHash('sha256').update(`${value.email}|${value.mobile}`).digest('hex').slice(0, 50)}`;
  const conn = await db.getConnection();
  let leadId;
  let created = false;
  let previousBatchIds = [];
  try {
    const [[lock]] = await conn.execute('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    if (lock.acquired !== 1) bad('The student is being saved. Please try again', 409);
    await conn.beginTransaction();
    const match = await findContact(conn, value);
    if (match?.kind === 'email_conflict') bad('This email belongs to a record with a different mobile. Confirm the student’s correct email and mobile before applying.', 409);
    // Pronto stores delivery-only contacts; it never creates or edits an inbox submission.
    const [privateRows] = await conn.execute("SELECT id,data FROM lms_records WHERE collection='pronto_contacts' AND record_email=? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.user_id'))=? ORDER BY created_at DESC LIMIT 100", [value.email,user.id]);
    const previous = privateRows.find(row => digits(row.data.mobile) === value.mobile);
    if (previous) {
      leadId = previous.id;
      previousBatchIds = Array.isArray(previous.data.batch_ids) ? previous.data.batch_ids : [];
      const original = match?.row.data;
      const record = markTestLead({...previous.data, ...original, ...value, id:leadId, user_id:user.id,
        original_inbound_id:match?.row.id || previous.data.original_inbound_id || null,
        batch_ids:previousBatchIds, connection_name:'Pronto',
        created_at:previous.data.created_at,
        extra_data:{...previous.data.extra_data,...original?.extra_data,entered_by:user.id}});
      await conn.execute("UPDATE lms_records SET data=? WHERE collection='pronto_contacts' AND id=?", [JSON.stringify(record),leadId]);
    } else {
      leadId = randomUUID();
      created = true;
      const original = match?.row.data;
      const record = markTestLead({ ...original, ...value, id:leadId, user_id:user.id,
        source:original?.source || source, campaign:original?.campaign ?? campaign,
        status:'Received', batch_ids:[], original_inbound_id:match?.row.id || null,
        connection_name:'Pronto', created_at:new Date().toISOString(),
        extra_data:{ ...original?.extra_data, attribution_medium:original?.extra_data?.attribution_medium || medium, entered_by:user.id },
      });
      await conn.execute("INSERT INTO lms_records (collection,id,data) VALUES ('pronto_contacts',?,?)", [leadId,JSON.stringify(record)]);
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    try { await conn.execute('SELECT RELEASE_LOCK(?)', [lockName]); } finally { conn.release(); }
  }
  const summary = await queueSelectedLeads(db, user, { lead_ids: [leadId], university_ids: universityIds }, null, { pronto: true });
  const [batchRows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'pronto_contacts' AND id = ?", [leadId]);
  const batchIds = (batchRows[0]?.data?.batch_ids || []).filter((id) => !previousBatchIds.includes(id)).slice(0, universityIds.length);
  return { lead_id: leadId, created, ...summary, batch_ids: batchIds, previous_results };
}
