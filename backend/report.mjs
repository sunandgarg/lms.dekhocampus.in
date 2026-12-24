import { isTestLead } from './test-leads.mjs';
import { maskContactData } from './mask-contact.mjs';

function csv(value) {
  const string = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(string) ? `'${string}` : string;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function* batchReport(db, batchId, { masked = false } = {}) {
  const extraKeys = new Set();
  const readPage = async (offset) => {
    const [rows] = await db.execute(
      "SELECT data FROM lms_records WHERE collection = 'leads' AND record_batch_id = ? ORDER BY created_at, id LIMIT 500 OFFSET ?",
      [batchId, offset],
    );
    return rows.map(({ data }) => typeof data === 'string' ? JSON.parse(data) : data);
  };
  let offset = 0;
  while (true) {
    const rows = await readPage(offset);
    for (const lead of rows.filter(lead => !isTestLead(lead))) for (const key of Object.keys(lead.extra_data || {})) extraKeys.add(key);
    if (rows.length < 500) break;
    offset += rows.length;
  }
  const standard = ['lead_id', 'name', 'email', 'mobile', 'address', 'city', 'state', 'course',
    'specialization', 'lead_source', 'lead_medium', 'lead_campaign', 'university_id'];
  const extras = [...extraKeys].sort();
  const fields = [...standard, ...extras, 'delivery_status', 'status_color', 'processed_at', 'partner_response'];
  yield fields.map(csv).join(',') + '\r\n';
  offset = 0;
  while (true) {
    const rows = await readPage(offset);
    for (const lead of rows) {
      if (isTestLead(lead)) continue;
      const status = lead.status === 'Success' ? 'Success' : lead.status === 'Duplicate' ? 'Duplicate' : 'Fail';
      const color = status === 'Success' ? 'Green' : status === 'Duplicate' ? 'Red' : 'Light yellow';
      const values = [lead.id, lead.name, lead.email, lead.mobile, lead.address, lead.city, lead.state,
        lead.course, lead.specialization, lead.lead_source, lead.lead_medium, lead.lead_campaign,
        lead.university_id, ...extras.map((key) => lead.extra_data?.[key]), status, color,
        lead.processed_at, lead.api_response];
      yield values.map((value, index) => csv(masked ? maskContactData(value, fields[index]) : value)).join(',') + '\r\n';
    }
    if (rows.length < 500) return;
    offset += rows.length;
  }
}

export async function* remainingLeadReport(db, batchId, { masked = false } = {}) {
  const [batches] = await db.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ?", [batchId]);
  const batch = batches[0]?.data;
  if (!batch || batch.execution_mode === 'browser') throw Object.assign(new Error('This batch needs its original CSV in the browser'), { status: 409 });
  const hit = Number.isInteger(batch.limit_hit_index) ? batch.limit_hit_index : -1;
  const readPage = async (offset) => {
    const [rows] = await db.execute(`SELECT lead_index, task FROM lms_lead_queue WHERE batch_id = ?
      AND (status IN ('queued', 'processing') OR lead_index = ?)
      ORDER BY lead_index LIMIT 500 OFFSET ?`, [batchId, hit, offset]);
    return rows.map((row) => typeof row.task === 'string' ? JSON.parse(row.task).leadData : row.task.leadData);
  };
  const keys = new Set(['name', 'email', 'mobile', 'state', 'city', 'course', 'specialization', 'leadSource', 'leadMedium', 'leadCampaign']);
  for (let offset = 0; ; offset += 500) {
    const rows = await readPage(offset);
    for (const lead of rows.filter(lead => !isTestLead(lead))) for (const key of Object.keys(lead)) keys.add(key);
    if (rows.length < 500) break;
  }
  const columns = [...keys];
  yield columns.map(csv).join(',') + '\r\n';
  for (let offset = 0; ; offset += 500) {
    const rows = await readPage(offset);
    for (const lead of rows.filter(lead => !isTestLead(lead))) yield columns.map((key) => csv(masked ? maskContactData(lead[key], key) : lead[key])).join(',') + '\r\n';
    if (rows.length < 500) return;
  }
}
