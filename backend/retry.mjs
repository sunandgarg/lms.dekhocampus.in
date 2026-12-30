import { executeRecords } from './records.mjs';
import { createHash } from 'node:crypto';
import { processLead } from './lead-processor.mjs';
import { finishOrQueueBatch } from './inbound.mjs';
import { saveSourceFile } from './archive.mjs';
import { matchingInboundRules, matchesInboundRule } from './inbound-routing.mjs';
import { applyInboundFieldOverrides, matchingFailureRetries } from './inbound-field-overrides.mjs';
import { shortPartnerReason } from './university-delivery-report.mjs';
import { cleanLeadName } from './lead-name.mjs';

function matchingData(data) {
  return { ...data, source: data.source || data.leadSource || '',
    medium: data.medium || data.leadMedium || '', campaign: data.campaign || data.leadCampaign || '' };
}

export function failureCorrectionForLead(rules, lead) {
  if (!lead?.extra_data?.inbound_lead_id || !lead.api_response) return null;
  const data = matchingData(leadData(lead));
  for (const rule of rules || []) {
    if (!rule.destination_ids?.includes(lead.university_id) || !matchesInboundRule(rule, data, data)) continue;
    const rows = matchingFailureRetries(rule.field_overrides?.[lead.university_id], data, String(lead.api_response));
    if (!rows.length) continue;
    const signature = createHash('sha256').update(JSON.stringify([rule.id, rows])).digest('hex');
    return { signature, rows };
  }
  return null;
}

function leadData(lead) {
  const data = { name: String(lead.name || ''), email: String(lead.email || ''), mobile: String(lead.mobile || ''),
    address: lead.address || '', city: lead.city || '', state: lead.state || '',
    course: lead.course || '', specialization: lead.specialization || '',
    leadSource: lead.lead_source || '', leadMedium: lead.lead_medium || '',
    leadCampaign: lead.lead_campaign || '' };
  for (const [key, value] of Object.entries(lead.extra_data || {})) {
    if (typeof value === 'string' && !['retry_of', 'retry_correction'].includes(key)) data[key] = value;
  }
  return data;
}

export function cleanRejectedName(name, response) {
  if (!/name\s+must\s+contain\s+alphabets/i.test(String(response || ''))) return '';
  const original = String(name || '').trim();
  const cleaned = cleanLeadName(original).name;
  return cleaned && cleaned !== original ? cleaned : '';
}

export async function retryApiConfig(db, lead) {
  let source = lead;
  for (let attempt = 0; source && attempt < 4; attempt++) {
    const [queued] = await db.execute('SELECT task FROM lms_lead_queue WHERE batch_id = ? AND lead_index = ? LIMIT 1',
      [source.batch_id, Number(source.extra_data?.lead_index) || 0]);
    if (queued[0]?.task?.apiConfig) return queued[0].task.apiConfig;
    const parentId = source.extra_data?.retry_of;
    if (!/^[0-9a-f-]{36}$/i.test(String(parentId || ''))) break;
    const { data } = await executeRecords(db, { table: 'leads', select: '*', single: true,
      filters: [{ field: 'id', op: 'eq', value: parentId }] });
    source = data;
  }
  return undefined;
}

export async function refreshedRetryApiConfig(db, lead, data, originalConfig) {
  if (!lead.extra_data?.inbound_lead_id) return originalConfig;
  const { data: university } = await executeRecords(db, { table: 'universities', select: 'id,column_mapping', single: true,
    filters: [{ field: 'id', op: 'eq', value: lead.university_id }] });
  if (!university) return originalConfig;
  const matchData = matchingData(data);
  const rules = await matchingInboundRules(db, matchData, matchData);
  const candidates = rules.filter((item) => item.destination_ids.includes(lead.university_id) && item.field_overrides?.[lead.university_id]);
  const response = String(lead.api_response || '');
  const rule = candidates.find((item) => matchingFailureRetries(item.field_overrides[lead.university_id], matchData, response).length) || candidates[0];
  const override = applyInboundFieldOverrides(matchData, matchData, university, rule?.field_overrides?.[lead.university_id],
    { retry: true, retryResponse: response });
  return override ? { ...originalConfig, ...override } : originalConfig;
}

export async function retryInboundDelivery({ db, s3, bucket, batchId, userId }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(batchId || ''))) {
    throw Object.assign(new Error('Choose a valid university delivery'), { status: 400 });
  }
  const { data: attempts } = await executeRecords(db, { table: 'leads', select: '*',
    filters: [{ field: 'batch_id', op: 'eq', value: batchId }, { field: 'deleted_at', op: 'is', value: null }], limit: 10 });
  const failed = attempts.find((lead) => ['Fail', 'failed'].includes(lead.status));
  const inboundId = failed?.extra_data?.inbound_lead_id;
  if (!inboundId) throw Object.assign(new Error('No failed incoming lead is available to retry'), { status: 409 });
  const { data: inbound } = await executeRecords(db, { table: 'inbound_leads', select: 'id,batch_ids,extra_data', single: true,
    filters: [{ field: 'id', op: 'eq', value: inboundId }, { field: 'deleted_at', op: 'is', value: null }] });
  if (inbound?.extra_data?.is_test_lead === true) {
    throw Object.assign(new Error('Testing leads cannot be retried'), { status: 409 });
  }
  if (!inbound?.batch_ids?.includes(batchId)) {
    throw Object.assign(new Error('This delivery is not linked to the incoming lead'), { status: 404 });
  }
  const result = await retryLeads({ db, s3, bucket, leadIds: [failed.id], userId });
  if (!result.retried) throw Object.assign(new Error('Delivery was already accepted, duplicated, or is being processed'), { status: 409 });
  return result;
}

export function retryableStatus(status, retryCount, force = false, maxRetries = Infinity, recheck = false) {
  if (recheck && ['Success', 'Duplicate', 'Retried'].includes(status)) return true;
  return (force ? ['Fail', 'failed', 'DLL_Blocked', 'Needs_Review', 'Archive_Error'] : ['Fail', 'failed', 'DLL_Blocked']).includes(status) &&
    (force || Number(retryCount || 0) < maxRetries);
}

export function retryContactKey(lead) {
 const email=String(lead.email||'').trim().toLowerCase(),mobile=String(lead.mobile||'').replace(/\D/g,'').slice(-10);
 return email&&mobile.length===10?JSON.stringify([lead.university_id,email,mobile]):String(lead.id);
}
// A persisted delivery references its incoming lead even if batch_ids omits an older attempt.
export async function linkRetryBatch(db, inboundId, retryBatchId) {
  const [linked] = await db.execute(`UPDATE lms_records SET data = JSON_SET(data, '$.batch_ids', JSON_ARRAY_INSERT(CASE WHEN JSON_TYPE(JSON_EXTRACT(data, '$.batch_ids')) = 'ARRAY' THEN JSON_EXTRACT(data, '$.batch_ids') ELSE JSON_ARRAY() END, '$[0]', ?))
    WHERE collection = 'inbound_leads' AND id = ?
    AND COALESCE(JSON_TYPE(JSON_EXTRACT(data, '$.deleted_at')), 'NULL') = 'NULL'
    AND COALESCE(JSON_EXTRACT(data, '$.extra_data.is_test_lead'), false) != true`,
  [retryBatchId, inboundId]);
  if (!linked.affectedRows) throw Object.assign(new Error('Incoming lead is no longer available for retry. Refresh the lead list.'), { status: 409 });
}

export async function retryLeads({ db, s3, bucket, leadIds, userId, maxRetries = Infinity, autoCorrection = '', force = false, recheck = false, queueOnly = false }) {
  if (!Array.isArray(leadIds) || !leadIds.length || leadIds.length > 100 ||
    leadIds.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) {
    throw Object.assign(new Error('Choose 1 to 100 valid leads'), { status: 400 });
  }
  const { data: found } = await executeRecords(db, { table: 'leads', select: '*',
    filters: [{ field: 'id', op: 'in', value: leadIds }, { field: 'deleted_at', op: 'is', value: null }], limit: 100 });
  const eligible = found.filter((lead) => retryableStatus(lead.status, lead.retry_count, force, maxRetries, recheck));
  if (!eligible.length) return { retried: 0, skipped: leadIds.length, results: [] };
  const results = [];
  const seenContacts = new Set();
  for (const lead of eligible) {
    const contactKey = retryContactKey(lead);
    if (seenContacts.has(contactKey)) {results.push({lead_id:lead.id,skipped:true,reason:'Same contact is already included in this retry run'});continue;}
    seenContacts.add(contactKey);
    if (/^[0-9a-f-]{36}$/i.test(String(lead.extra_data?.inbound_lead_id || ''))) {
      const { data: inbound } = await executeRecords(db, { table: 'inbound_leads', select: 'batch_ids,extra_data,deleted_at', single: true,
        filters: [{ field: 'id', op: 'eq', value: lead.extra_data.inbound_lead_id }] });
      if (!inbound || inbound.deleted_at) {
        results.push({lead_id:lead.id,skipped:true,reason:'Incoming lead was deleted or is unavailable; remaining leads will continue'});
        continue;
      }
      if (inbound?.extra_data?.is_test_lead === true) {
        results.push({ lead_id: lead.id, skipped: true, reason: 'Testing lead' });
        continue;
      }
      const batchIds = Array.isArray(inbound?.batch_ids) ? inbound.batch_ids : [];
      if (batchIds.length && !recheck) {
        let alreadyAccepted = false;
        for (let offset = 0; offset < batchIds.length && !alreadyAccepted; offset += 500) {
          const group = batchIds.slice(offset, offset + 500);
          const [accepted] = await db.execute(`SELECT data FROM lms_records WHERE collection = 'leads'
            AND record_batch_id IN (${group.map(() => '?').join(',')}) AND record_university_id = ?
            AND record_status IN ('Success', 'Duplicate') LIMIT 1001`, [...group, lead.university_id]);
          if(accepted.length>1000) throw Object.assign(new Error('Too much delivery history to check safely'),{status:409});
          alreadyAccepted = accepted.some(row=>String(row.data?.email||'').trim().toLowerCase()===String(lead.email||'').trim().toLowerCase() && String(row.data?.mobile||'').replace(/\D/g,'').slice(-10)===String(lead.mobile||'').replace(/\D/g,'').slice(-10));
        }
        if (alreadyAccepted) { results.push({ lead_id: lead.id, skipped: true, reason: 'Already accepted or duplicate at this university' }); continue; }
      }
    }
    if (lead.extra_data?.retry_pending_batch_id) {
      const {data: pending} = await executeRecords(db,{table:'upload_batches',select:'status',single:true,
        filters:[{field:'id',op:'eq',value:lead.extra_data.retry_pending_batch_id}]});
      if (pending && ['processing','scheduled','uploading','paused'].includes(pending.status)) {
        results.push({lead_id:lead.id,skipped:true,reason:'A retry for this lead is already pending',batch_id:lead.extra_data.retry_pending_batch_id});continue;
      }
    }
    const email = String(lead.email || '').trim().toLowerCase();
    const mobile = String(lead.mobile || '').replace(/\D/g, '').slice(-10);
    if (!recheck && email && mobile.length === 10) {
      const [accepted] = await db.execute(`SELECT data FROM lms_records WHERE collection = 'leads'
        AND record_email = ? AND record_university_id = ? AND record_status IN ('Success', 'Duplicate') LIMIT 1001`,
      [email, lead.university_id]);
      if (accepted.length > 1000 || accepted.some((row) =>
        String(row.data?.mobile || '').replace(/\D/g, '').slice(-10) === mobile)) {
        results.push({ lead_id: lead.id, skipped: true, reason: 'Already accepted or duplicate at this university' });
        continue;
      }
    }
    const { data: batch } = await executeRecords(db, { table: 'upload_batches', action: 'insert', select: 'id', single: true,
      returnRows: true, values: { university_id: lead.university_id, user_id: userId,
        file_name: `Retry of ${lead.id}`, total_leads: 1, status: 'processing', processed_count: 0,
        ...(lead.extra_data?.contact_variant ? { contact_variant: lead.extra_data.contact_variant,
          contact_key: createHash('sha256').update(`${email}|${mobile}`).digest('hex') } : {}) } });
    let deliveryStarted = false;
    try {
      const data = leadData(lead);
      const cleanedName = cleanRejectedName(data.name, lead.api_response);
      if (cleanedName) data.name = cleanedName;
      const fields = Object.keys(data);
      const cell = (value) => `"${String(value || '').replaceAll('"', '""')}"`;
      const csv = fields.map(cell).join(',') + '\n' + fields.map((field) => cell(data[field])).join(',') + '\n';
      await saveSourceFile({ s3, bucket, batchId: batch.id, filename: 'retry.csv', body: Buffer.from(csv) });
      const [claimed] = await db.execute(
        `UPDATE lms_records SET data = JSON_SET(data, '$.status', 'Retrying') WHERE collection = 'leads' AND id = ? AND record_status = ? AND COALESCE(JSON_TYPE(JSON_EXTRACT(data, '$.deleted_at')), 'NULL') = 'NULL'`,
        [lead.id, lead.status],
      );
      if (!claimed.affectedRows) {
        await executeRecords(db, { table: 'upload_batches', action: 'update', filters: [{ field: 'id', op: 'eq', value: batch.id }],
          values: { status: 'cancelled' } });
        results.push({ lead_id: lead.id, skipped: true });
        continue;
      }
      const originalConfig = await retryApiConfig(db, lead);
      const currentConfig = await refreshedRetryApiConfig(db, lead, data, originalConfig);
      const inboundId = lead.extra_data?.inbound_lead_id;
      if (/^[0-9a-f-]{36}$/i.test(String(inboundId || ''))) {
        await linkRetryBatch(db, inboundId, batch.id);
      }
      deliveryStarted = true;
      const task = { universityId: lead.university_id, batchId: batch.id, leadIndex: 0,
          sourceLabel: autoCorrection ? 'Automatic field correction' : 'Manual Retry',
          leadData: data, apiConfig: currentConfig,
          retryCount: Number(lead.retry_count || 0) + 1, retryOf: lead.id, retryCorrection: autoCorrection };
      const result = queueOnly ? {status:'Rate_Limited',response:'Queued for paced retry',retryAfterMs:1000}
        : await processLead({ db, s3, bucket, userId, task });
      await finishOrQueueBatch(db, task, result);
      await db.execute("UPDATE lms_records SET data = JSON_SET(data, '$.status', ?, '$.retry_count', ?, '$.extra_data.retry_pending_batch_id', ?) WHERE collection = 'leads' AND id = ?",
        [['Success','Duplicate'].includes(lead.status) ? lead.status : 'Retried', Number(lead.retry_count || 0) + 1, result.status === 'Rate_Limited' ? batch.id : null, lead.id]);
      results.push({ lead_id: lead.id, status: result.status, batch_id: batch.id,
        reason: shortPartnerReason(result.response) });
    } catch (error) {
      // Once delivery starts, a thrown error can mean the partner received the lead.
      // Keep it out of automatic retries until the S3 transaction is reviewed.
      await db.execute("UPDATE lms_records SET data = JSON_SET(data, '$.status', ?) WHERE collection = 'leads' AND id = ? AND record_status = 'Retrying'",
        [deliveryStarted && !['Success','Duplicate'].includes(lead.status) ? 'Needs_Review' : lead.status, lead.id]);
      await executeRecords(db, { table: 'upload_batches', action: 'update', filters: [{ field: 'id', op: 'eq', value: batch.id }],
        values: { status: 'failed', error_message: deliveryStarted
          ? `Retry outcome needs review before another send: ${String(error.message || error)}`
          : String(error.message || error) } });
      if (!deliveryStarted && error.status === 409) {
        results.push({lead_id:lead.id,skipped:true,reason:error.message});continue;
      }
      throw error;
    }
  }
  return { retried: results.filter((item) => !item.skipped).length, skipped: leadIds.length - results.filter((item) => !item.skipped).length, results };
}

let autoRetryRunning = false;
let retryScanOffset = 0;
let locationRetryRunning = false;

export function locationCorrectionUniversities(rules) {
  const ids = new Set();
  for (const rule of rules) for (const id of rule.destination_ids || []) {
    const settings = rule.field_overrides?.[id];
    const explicit = Array.isArray(settings?.failureRetries) && settings.failureRetries.length > 0;
    const fallback = (Array.isArray(settings?.transforms) ? settings.transforms : []).some(row =>
      ['state', 'city'].includes(row?.sourceField) && !String(row?.equals || '').trim() &&
      typeof row?.value === 'string' && row.value.trim());
    if (typeof id === 'string' && (explicit || fallback)) ids.add(id);
  }
  return [...ids];
}

export async function runLocationRetries({ db, s3, bucket }) {
  if (locationRetryRunning) return;
  locationRetryRunning = true;
  try {
    const { data: rules } = await executeRecords(db, { table: 'inbound_routing_rules', select: '*',
      filters: [{ field: 'status', op: 'eq', value: 'Active' }],
      order: [{ field: 'priority', ascending: true }], limit: 100 });
    const universityIds = locationCorrectionUniversities(rules);
    if (!universityIds.length) return;
    const [rows] = await db.execute(`SELECT id, data FROM lms_records FORCE INDEX (records_inbound) WHERE collection = 'leads'
      AND record_inbound_id IS NOT NULL AND record_status = 'Fail' AND record_university_id IN (${universityIds.map(() => '?').join(',')})
      AND COALESCE(JSON_TYPE(JSON_EXTRACT(data, '$.deleted_at')), 'NULL') = 'NULL'
      AND JSON_EXTRACT(data, '$.extra_data.inbound_lead_id') IS NOT NULL
      AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%state%'
        OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%city%')
      ORDER BY created_at DESC LIMIT 200`, universityIds);
    if (!rows.length) return;
    let sent = 0;
    for (const row of rows) {
      const lead = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      const correction = failureCorrectionForLead(rules, lead);
      if (!correction || !lead.user_id || correction.signature === lead.extra_data?.retry_correction ||
          Number(lead.retry_count || 0) >= 3 || Date.now() - new Date(lead.processed_at || 0).getTime() < 10_000) continue;
      try {
        const result = await retryLeads({ db, s3, bucket, leadIds: [row.id], userId: lead.user_id,
          maxRetries: 3, autoCorrection: correction.signature });
        sent += result.retried;
      } catch (error) { console.error('Location correction failed for lead', row.id, error); }
      if (sent >= 10) break;
    }
  } finally { locationRetryRunning = false; }
}

// One-row lookahead avoids a full COUNT of every historical failure each minute.
export async function fetchRetryScanPage(db, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid retry scan offset');
  const [rows] = await db.execute(`SELECT data FROM lms_records FORCE INDEX (records_retry_scan)
    WHERE collection='leads' AND record_retry_eligible=1
    ORDER BY created_at DESC LIMIT ? OFFSET ?`, [201,offset]);
  const data=rows.map(row=>typeof row.data==='string'?JSON.parse(row.data):row.data);
  return { failed: data.slice(0, 200), nextOffset: data.length > 200 ? offset + 200 : 0 };
}

export async function runAutoRetries({ db, s3, bucket }) {
  if (autoRetryRunning) return;
  autoRetryRunning = true;
  try {
    const indiaTime = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const part = (name) => indiaTime.find((item) => item.type === name)?.value;
    const today = `${part('year')}-${part('month')}-${part('day')}`;
    if (Number(part('hour')) >= 1) {
      const [blocked] = await db.execute(`SELECT id, data FROM lms_records WHERE collection = 'leads'
        AND record_status = 'DLL_Blocked' AND COALESCE(JSON_TYPE(JSON_EXTRACT(data, '$.deleted_at')), 'NULL') = 'NULL'
        AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.processed_at')) < ? ORDER BY created_at LIMIT 100`, [new Date(`${today}T00:00:00+05:30`).toISOString()]);
      for (const row of blocked) {
        const lead = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
        if (!lead.user_id) continue;
        try { await retryLeads({ db, s3, bucket, leadIds: [row.id], userId: lead.user_id, maxRetries: 365 }); }
        catch (error) { console.error('Daily-limit retry failed for lead', row.id, error); }
      }
    }
    const page = await fetchRetryScanPage(db, retryScanOffset);
    const failed = page.failed;
    retryScanOffset = page.nextOffset;
    const { data: correctionRules } = await executeRecords(db, { table: 'inbound_routing_rules', select: '*',
      filters: [{ field: 'status', op: 'eq', value: 'Active' }],
      order: [{ field: 'priority', ascending: true }], limit: 100 });
    const universityCache = new Map();
    let correctionRuns = 0;
    for (const lead of failed) {
      const cleanedName = cleanRejectedName(lead.name, lead.api_response);
      if (cleanedName && lead.user_id && Number(lead.retry_count || 0) < 3) {
        if (correctionRuns >= 10 || Date.now() - new Date(lead.processed_at || 0).getTime() < 30_000) continue;
        try {
          const result = await retryLeads({ db, s3, bucket, leadIds: [lead.id], userId: lead.user_id,
            maxRetries: 3, autoCorrection: `name-cleanup:${createHash('sha256').update(cleanedName).digest('hex')}` });
          correctionRuns += result.retried;
        } catch (error) { console.error('Name correction failed for lead', lead.id, error); }
        continue;
      }
      if (lead.extra_data?.inbound_lead_id) {
        const correction = failureCorrectionForLead(correctionRules, lead);
        if (correction && lead.user_id && correction.signature !== lead.extra_data?.retry_correction &&
            Number(lead.retry_count || 0) < 3) {
          if (correctionRuns >= 10 || Date.now() - new Date(lead.processed_at || 0).getTime() < 30_000) continue;
          try {
            const result = await retryLeads({ db, s3, bucket, leadIds: [lead.id], userId: lead.user_id,
              maxRetries: 3, autoCorrection: correction.signature });
            correctionRuns += result.retried;
          } catch (error) { console.error('Response-matched correction failed for lead', lead.id, error); }
          continue;
        }
        if (lead.extra_data?.retry_correction || correction) continue;
      }
      let university = universityCache.get(lead.university_id);
      if (university === undefined) {
        const result = await executeRecords(db, { table: 'universities', select: 'auto_retry_enabled, auto_retry_delay_minutes, auto_retry_max_attempts',
          filters: [{ field: 'id', op: 'eq', value: lead.university_id }], single: true });
        university = result.data || null;
        universityCache.set(lead.university_id, university);
      }
      if (!lead.user_id || !university?.auto_retry_enabled || Number(lead.retry_count || 0) >= Number(university.auto_retry_max_attempts || 3)) continue;
      const delay = Math.max(5, Number(university.auto_retry_delay_minutes || 30)) * 60_000;
      if (Date.now() - new Date(lead.processed_at || 0).getTime() < delay) continue;
      // shortcut: partner timeouts can be ambiguous; enable automatic retry only for partners that deduplicate leads.
      try { await retryLeads({ db, s3, bucket, leadIds: [lead.id], userId: lead.user_id,
        maxRetries: Number(university.auto_retry_max_attempts || 3) }); }
      catch (error) { console.error('Automatic retry failed for lead', lead.id, error); }
    }
  } finally { autoRetryRunning = false; }
}
