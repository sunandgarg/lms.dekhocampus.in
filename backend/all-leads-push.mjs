import { isTestLead } from './test-leads.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { isAdmin } from './access.mjs';
import { executeRecords } from './records.mjs';
import { matchingInboundRules } from './inbound-routing.mjs';
import { applyInboundFieldOverrides } from './inbound-field-overrides.mjs';
import { cleanLeadName } from './lead-name.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }

function selectedLeadData(lead) {
  const extra = Object.fromEntries(Object.entries(lead.extra_data || {}).filter(([key, value]) =>
    typeof value === 'string' && key !== 'original_name' && !/(?:api.?key|access.?key|secret|token|password|authorization)/i.test(key)));
  return { ...extra, name: cleanLeadName(lead.name).name, email: String(lead.email || ''),
    mobile: String(lead.mobile || ''), city: String(lead.city || ''), state: String(lead.state || extra.state || ''),
    course: String(lead.course || ''), leadSource: String(lead.source || ''),
    leadMedium: String(extra.attribution_medium || extra.utm_medium || extra.lead_medium || extra.medium || ''),
    leadCampaign: String(lead.campaign || ''), inbound_lead_id: lead.id };
}

function matchData(leadData) {
  return { ...leadData, source: leadData.leadSource, medium: leadData.leadMedium, campaign: leadData.leadCampaign };
}

export async function queueMatchingAutomations(db, user, input) {
  const leadIds = [...new Set(input?.lead_ids || [])];
  if (!Array.isArray(input?.lead_ids) || !leadIds.length || leadIds.length > 10 ||
      leadIds.some((id) => typeof id !== 'string' || !UUID.test(id))) bad('Choose 1 to 10 valid leads');
  const { data: leads } = await executeRecords(db, { table: 'inbound_leads', select: '*',
    filters: [{ field: 'id', op: 'in', value: leadIds }, { field: 'deleted_at', op: 'is', value: null }], limit: leadIds.length });
  if (leads.length !== leadIds.length) bad('A selected lead is unavailable', 404);
  if (leads.some((lead) => lead.extra_data?.is_test_lead === true)) bad('Testing leads cannot be pushed', 409);
  const summary = { queued: 0, already_delivered: 0, in_progress_or_review: 0,
    no_matching_rules: 0, by_university: {} };
  for (const lead of leads) {
    const data = selectedLeadData(lead);
    const rules = await matchingInboundRules(db, { ...matchData(data), original_name: lead.extra_data?.original_name ?? lead.name }, data);
    const destinations = [...new Set(rules.flatMap((rule) => rule.destination_ids).filter((id) => UUID.test(id)))];
    if (!destinations.length) { summary.no_matching_rules++; continue; }
    for (let start = 0; start < destinations.length; start += 10) {
      const result = await queueSelectedLeads(db, user, { lead_ids: [lead.id], university_ids: destinations.slice(start, start + 10) });
      for (const field of ['queued', 'already_delivered', 'in_progress_or_review']) summary[field] += result[field];
      for (const [id, counts] of Object.entries(result.by_university)) {
        const row = summary.by_university[id] ||= { queued: 0, already_delivered: 0, in_progress_or_review: 0 };
        for (const field of ['queued', 'already_delivered', 'in_progress_or_review']) row[field] += counts[field];
      }
    }
  }
  return summary;
}

export function destinationDecision(batches, attempts, universityId) {
  const linked = batches.filter((batch) => batch.university_id === universityId);
  const results = attempts.filter((attempt) => attempt.university_id === universityId);
  if (results.some((attempt) => ['Success', 'Duplicate'].includes(attempt.status))) return 'already_delivered';
  if (linked.some((batch) => ['uploading', 'scheduled', 'processing', 'paused'].includes(batch.status)) ||
      results.some((attempt) => ['Retrying', 'Needs_Review', 'Archive_Error'].includes(attempt.status))) return 'in_progress_or_review';
  if (linked.length && !results.some((attempt) => ['Fail', 'failed', 'DLL_Blocked'].includes(attempt.status))) return 'in_progress_or_review';
  return 'queue';
}

export async function queueSelectedLeads(db, user, input, sheetContact = null, context = {}) {
  const leadIds = [...new Set(input?.lead_ids || [])];
  const universityIds = [...new Set(input?.university_ids || [])];
  if (!Array.isArray(input?.lead_ids) || !Array.isArray(input?.university_ids) ||
      !leadIds.length || leadIds.length > 100 || !universityIds.length || universityIds.length > 10 ||
      [...leadIds, ...universityIds].some((id) => typeof id !== 'string' || !UUID.test(id))) {
    bad('Choose up to 100 leads and 1 to 10 universities');
  }
  const { data: universities } = await executeRecords(db, { table: 'universities', select: 'id,column_mapping',
    filters: [{ field: 'id', op: 'in', value: universityIds }], limit: universityIds.length });
  if (universities.length !== universityIds.length) bad('A university is unavailable', 404);
  const byUniversity = new Map(universities.map((university) => [university.id, university]));
  const by_university = Object.fromEntries(universityIds.map((id) => [id,
    { queued: 0, already_delivered: 0, in_progress_or_review: 0 }]));
  const summary = { queued: 0, already_delivered: 0, in_progress_or_review: 0, by_university };

  const collection = context.pronto ? 'pronto_contacts' : 'inbound_leads';
  for (const leadId of leadIds) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(`SELECT data FROM lms_records WHERE collection = '${collection}' AND id = ? FOR UPDATE`, [leadId]);
      if(sheetContact && !isAdmin(user)){ const [work]=await connection.execute("SELECT data FROM lms_records WHERE collection='counsellor_work' AND id=?",[leadId]); if(work[0]?.data?.assigned_to!==user.id) bad('Student assignment changed. Reload the sheet.',403); }
      const original = rows[0]?.data;
      if (context.pronto && original?.user_id !== user.id) bad('This Pronto entry belongs to another user', 403);
      const lead = original && sheetContact ? {...original,...sheetContact.contact} : original;
      if (!lead || lead.deleted_at) bad('A selected lead is unavailable', 404);
      if (isTestLead(lead)) bad('Testing leads cannot be pushed', 409);
      const ownBatchIds = Array.isArray(lead.batch_ids) ? [...lead.batch_ids] : [];
      const batchIds = [...ownBatchIds];
      const email = String(lead.email || '').trim().toLowerCase();
      const mobile = String(lead.mobile || '').replace(/\D/g, '').slice(-10);
      if (email && mobile.length === 10) {
        const [sameEmail] = await connection.execute(
          context.pronto ? "SELECT data FROM lms_records WHERE collection IN ('inbound_leads','pronto_contacts') AND record_email = ? LIMIT 1001" : "SELECT data FROM lms_records WHERE collection = 'inbound_leads' AND record_email = ? LIMIT 1001", [email]);
        if (sameEmail.length > 1000) bad('This email has too much delivery history to check', 409);
        for (const row of sameEmail) {
          const other = row.data;
          if (other.id === leadId || String(other.mobile || '').replace(/\D/g, '').slice(-10) !== mobile) continue;
          for (const id of Array.isArray(other.batch_ids) ? other.batch_ids : []) {
            if (UUID.test(id) && !batchIds.includes(id)) batchIds.push(id);
          }
        }
      }
      const contactKey=createHash('sha256').update(email+'|'+mobile).digest('hex');
      const batches = [];
      const attempts = [];
      for (let offset = 0; offset < batchIds.length; offset += 500) {
        const group = batchIds.slice(offset, offset + 500);
        const marks = group.map(() => '?').join(',');
        const [oldBatches] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id IN (${marks})`, group);
        const [oldAttempts] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'leads' AND record_batch_id IN (${marks})`, group);
        batches.push(...oldBatches.map((row) => row.data));
        attempts.push(...oldAttempts.map((row) => row.data));
      }
      if (email && mobile.length === 10) {
        const [accepted] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'leads'
          AND record_email = ? AND record_university_id IN (${universityIds.map(() => '?').join(',')})
          AND record_status IN ('Success', 'Duplicate') LIMIT 1001`, [email, ...universityIds]);
        if (accepted.length > 1000) bad('This contact has too much accepted delivery history to check', 409);
        attempts.push(...accepted.map((row) => ({...row.data,email:row.data.email||email})).filter((item) =>
          String(item.mobile || '').replace(/\D/g, '').slice(-10) === mobile));
      }
      const leadData = selectedLeadData(lead);
      if (context.pronto) {
        if (lead.original_inbound_id) leadData.inbound_lead_id = lead.original_inbound_id;
        else delete leadData.inbound_lead_id;
        leadData.pronto_contact_id = leadId;
      }
      if(sheetContact) leadData.contact_variant=sheetContact.variant;
      const rules = await matchingInboundRules(connection, matchData(leadData), leadData);
      for (const universityId of universityIds) {
        const sameContact = item => String(item.email||'').trim().toLowerCase()===email && String(item.mobile||'').replace(/\D/g,'').slice(-10)===mobile;
        const contactAttempts = attempts.filter(sameContact);
        const contactBatches = sheetContact?.variant === 'alternate' ? batches.filter(b=>b.contact_variant==='alternate' && b.contact_key===contactKey) : batches.filter(b=>b.contact_variant!=='alternate');
        const decision = destinationDecision(contactBatches, contactAttempts, universityId);
        if (decision !== 'queue') { summary[decision]++; by_university[universityId][decision]++; continue; }
        const batchId = randomUUID();
        const rule = rules.find((item) => item.destination_ids.includes(universityId) && item.field_overrides?.[universityId]);
        const apiConfig = applyInboundFieldOverrides(leadData, leadData, byUniversity.get(universityId),
          rule?.field_overrides?.[universityId]);
        await executeRecords(connection, { table: 'upload_batches', action: 'insert', values: {
          id: batchId, university_id: universityId, user_id: user.id, file_name: context.pronto ? 'Pronto manual entry' : 'All Leads selection',
          total_leads: 1, status: 'processing', is_paused: false, is_cancelled: false,
          processed_count: 0, success_count: 0, fail_count: 0, duplicate_count: 0,
          source_label: leadData.leadSource, push_concurrency: 1,
          contact_variant: sheetContact?.variant || 'primary', contact_key: contactKey,
        } });
        const task = { universityId, batchId, leadIndex: 0, sourceLabel: leadData.leadSource,
          leadData, apiConfig: apiConfig || undefined };
        await connection.execute('INSERT INTO lms_lead_queue (batch_id, lead_index, task) VALUES (?, 0, ?)',
          [batchId, JSON.stringify(task)]);
        batchIds.unshift(batchId);
        ownBatchIds.unshift(batchId);
        summary.queued++;
        by_university[universityId].queued++;
      }
      await connection.execute(`UPDATE lms_records SET data = JSON_SET(data, '$.batch_ids', CAST(? AS JSON)) WHERE collection = '${collection}' AND id = ?`,
        [JSON.stringify(ownBatchIds), leadId]);
      if (context.pronto && lead.original_inbound_id) {
        const [linkedRows] = await connection.execute("SELECT data FROM lms_records WHERE collection='inbound_leads' AND id=? FOR UPDATE", [lead.original_inbound_id]);
        const linked = linkedRows[0]?.data;
        if (linked && !linked.deleted_at) {
          const merged = [...new Set([...(linked.batch_ids || []), ...ownBatchIds])];
          await connection.execute("UPDATE lms_records SET data=JSON_SET(data,'$.batch_ids',CAST(? AS JSON)) WHERE collection='inbound_leads' AND id=?", [JSON.stringify(merged),lead.original_inbound_id]);
        }
      }
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  return summary;
}
