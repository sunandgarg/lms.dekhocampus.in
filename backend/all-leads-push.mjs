import { randomUUID } from 'node:crypto';
import { executeRecords } from './records.mjs';
import { matchingInboundRules } from './inbound-routing.mjs';
import { applyInboundFieldOverrides } from './inbound-field-overrides.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }

export function destinationDecision(batches, attempts, universityId) {
  const linked = batches.filter((batch) => batch.university_id === universityId);
  const results = attempts.filter((attempt) => attempt.university_id === universityId);
  if (results.some((attempt) => ['Success', 'Duplicate'].includes(attempt.status))) return 'already_delivered';
  if (linked.some((batch) => ['uploading', 'scheduled', 'processing', 'paused'].includes(batch.status)) ||
      results.some((attempt) => ['Retrying', 'Needs_Review', 'Archive_Error'].includes(attempt.status))) return 'in_progress_or_review';
  if (linked.length && !results.some((attempt) => ['Fail', 'failed', 'DLL_Blocked'].includes(attempt.status))) return 'in_progress_or_review';
  return 'queue';
}

export async function queueSelectedLeads(db, user, input) {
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
  const summary = { queued: 0, already_delivered: 0, in_progress_or_review: 0 };

  for (const leadId of leadIds) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'inbound_leads' AND id = ? FOR UPDATE", [leadId]);
      const lead = rows[0]?.data;
      if (!lead || lead.deleted_at) bad('A selected lead is unavailable', 404);
      const ownBatchIds = Array.isArray(lead.batch_ids) ? [...lead.batch_ids] : [];
      const batchIds = [...ownBatchIds];
      if (batchIds.length > 1000) bad('This lead has too much delivery history to check', 409);
      const email = String(lead.email || '').trim().toLowerCase();
      const mobile = String(lead.mobile || '').replace(/\D/g, '').slice(-10);
      if (email && mobile.length === 10) {
        const [sameEmail] = await connection.execute(
          "SELECT data FROM lms_records WHERE collection = 'inbound_leads' AND record_email = ? LIMIT 1001", [email]);
        if (sameEmail.length > 1000) bad('This email has too much delivery history to check', 409);
        for (const row of sameEmail) {
          const other = row.data;
          if (other.id === leadId || String(other.mobile || '').replace(/\D/g, '').slice(-10) !== mobile) continue;
          for (const id of Array.isArray(other.batch_ids) ? other.batch_ids : []) {
            if (UUID.test(id) && !batchIds.includes(id)) batchIds.push(id);
          }
        }
      }
      if (batchIds.length > 1000) bad('This contact has too much delivery history to check', 409);
      const batches = [];
      const attempts = [];
      if (batchIds.length) {
        const marks = batchIds.map(() => '?').join(',');
        const [oldBatches] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id IN (${marks})`, batchIds);
        const [oldAttempts] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'leads' AND record_batch_id IN (${marks})`, batchIds);
        batches.push(...oldBatches.map((row) => row.data));
        attempts.push(...oldAttempts.map((row) => row.data));
      }
      if (email && mobile.length === 10) {
        const [accepted] = await connection.execute(`SELECT data FROM lms_records WHERE collection = 'leads'
          AND record_email = ? AND record_university_id IN (${universityIds.map(() => '?').join(',')})
          AND record_status IN ('Success', 'Duplicate') LIMIT 1001`, [email, ...universityIds]);
        if (accepted.length > 1000) bad('This contact has too much accepted delivery history to check', 409);
        attempts.push(...accepted.map((row) => row.data).filter((item) =>
          String(item.mobile || '').replace(/\D/g, '').slice(-10) === mobile));
      }
      const extra = Object.fromEntries(Object.entries(lead.extra_data || {}).filter(([key, value]) =>
        typeof value === 'string' && !/(?:api.?key|access.?key|secret|token|password|authorization)/i.test(key)));
      const leadData = { ...extra, name: String(lead.name || ''), email: String(lead.email || ''),
        mobile: String(lead.mobile || ''), city: String(lead.city || ''), state: String(lead.state || extra.state || ''),
        course: String(lead.course || ''), leadSource: String(lead.source || ''),
        leadMedium: String(extra.attribution_medium || extra.utm_medium || extra.lead_medium || extra.medium || ''),
        leadCampaign: String(lead.campaign || ''), inbound_lead_id: lead.id };
      const rules = await matchingInboundRules(connection, { ...leadData, source: leadData.leadSource,
        medium: leadData.leadMedium, campaign: leadData.leadCampaign }, leadData);
      for (const universityId of universityIds) {
        const decision = destinationDecision(batches, attempts, universityId);
        if (decision !== 'queue') { summary[decision]++; continue; }
        const batchId = randomUUID();
        const rule = rules.find((item) => item.destination_ids.includes(universityId) && item.field_overrides?.[universityId]);
        const apiConfig = applyInboundFieldOverrides(leadData, leadData, byUniversity.get(universityId),
          rule?.field_overrides?.[universityId]);
        await executeRecords(connection, { table: 'upload_batches', action: 'insert', values: {
          id: batchId, university_id: universityId, user_id: user.id, file_name: 'All Leads selection',
          total_leads: 1, status: 'processing', is_paused: false, is_cancelled: false,
          processed_count: 0, success_count: 0, fail_count: 0, duplicate_count: 0,
          source_label: leadData.leadSource, push_concurrency: 1,
        } });
        const task = { universityId, batchId, leadIndex: 0, sourceLabel: leadData.leadSource,
          leadData, apiConfig: apiConfig || undefined };
        await connection.execute('INSERT INTO lms_lead_queue (batch_id, lead_index, task) VALUES (?, 0, ?)',
          [batchId, JSON.stringify(task)]);
        batchIds.unshift(batchId);
        ownBatchIds.unshift(batchId);
        summary.queued++;
      }
      await connection.execute("UPDATE lms_records SET data = JSON_SET(data, '$.batch_ids', CAST(? AS JSON)) WHERE collection = 'inbound_leads' AND id = ?",
        [JSON.stringify(ownBatchIds), leadId]);
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  return summary;
}
