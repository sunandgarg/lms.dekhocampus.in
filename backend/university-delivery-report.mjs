const INDIA_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
import { maskContactData } from './mask-contact.mjs';

const NEEDS_ACTION = new Set(['Fail', 'failed', 'Failed', 'Needs_Review', 'Archive_Error', 'DLL_Blocked']);

function csv(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function shortPartnerReason(response) {
  let value = String(response || '');
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed === 'object' && parsed) value = String(parsed.message || parsed.error || parsed.reason || parsed.response || value);
  } catch { /* Partner replies may be plain text. */ }
  return value.replace(/\s+/g, ' ').slice(0, 180);
}

export async function* universityDeliveryCsv(db, { from, to, masked = false, actionOnly = false, reviewOnly = false, campaign = '' }) {
  const [start, end] = reportRange(from, to);
  const fields = ['Attempt ID', 'Lead ID', 'Pushed at (IST)', 'University', 'Name', 'Email', 'Mobile', 'State', 'City',
    'Course', 'Source', 'Medium', 'Campaign', 'Result', 'Action', 'Short reason', 'Retry count', 'Batch ID'];
  yield fields.map(csv).join(',') + '\r\n';
  let lastDate = '';
  let lastId = '';
  while (true) {
    const [rows] = await db.execute(`SELECT l.id, l.data, l.created_at,
      COALESCE(JSON_UNQUOTE(JSON_EXTRACT(i.data, '$.campaign')), JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.lead_campaign')), '') AS incoming_campaign,
      JSON_UNQUOTE(JSON_EXTRACT(i.data, '$.extra_data.is_test_lead')) AS is_test_lead,
      COALESCE(JSON_UNQUOTE(JSON_EXTRACT(u.data, '$.name')), 'Unknown university') AS university
      FROM lms_records l LEFT JOIN lms_records u ON u.collection = 'universities' AND u.id = l.record_university_id
      LEFT JOIN lms_records i ON i.collection = 'inbound_leads' AND i.id = JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.extra_data.inbound_lead_id'))
      WHERE l.collection = 'leads' AND l.created_at >= ? AND l.created_at < ?
        AND (JSON_EXTRACT(l.data, '$.deleted_at') IS NULL OR JSON_TYPE(JSON_EXTRACT(l.data, '$.deleted_at')) = 'NULL')
        AND (l.created_at > ? OR (l.created_at = ? AND l.id > ?))
      ORDER BY l.created_at, l.id LIMIT 500`, [start, end, lastDate || start, lastDate || start, lastId]);
    for (const row of rows) {
      const lead = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      if (String(row.is_test_lead) === 'true' || lead.extra_data?.is_test_lead === true) continue;
      const leadCampaign = row.incoming_campaign ?? lead.lead_campaign ?? '';
      if (campaign && (campaign === '__missing__' ? !!leadCampaign : leadCampaign !== campaign)) continue;
      const status = String(lead.status || 'Pending');
      const action = status.toLowerCase() === 'duplicate' ? 'Review duplicate' :
        NEEDS_ACTION.has(status) ? (status === 'Needs_Review' ? 'Verify with university' : 'Fix and retry') : '';
      if (actionOnly && !NEEDS_ACTION.has(status)) continue;
      if (reviewOnly && !action) continue;
      const pushedAt = new Date(row.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
      const values = [row.id, lead.extra_data?.inbound_lead_id || lead.id, pushedAt, row.university,
        lead.name, lead.email, lead.mobile, lead.state, lead.city, lead.course,
        lead.lead_source, lead.lead_medium, leadCampaign, status, action,
        shortPartnerReason(lead.api_response), lead.retry_count ?? 0, lead.batch_id];
      yield values.map((value, index) => csv(masked ? maskContactData(value, fields[index]) : value)).join(',') + '\r\n';
    }
    if (rows.length < 500) return;
    lastDate = rows.at(-1).created_at;
    lastId = rows.at(-1).id;
  }
}

function indiaMidnightUtc(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw Object.assign(new Error('Choose a valid report date'), { status: 400 });
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.toISOString().slice(0, 10) !== value) throw Object.assign(new Error('Choose a valid report date'), { status: 400 });
  return date.getTime() - INDIA_OFFSET_MS;
}

export function reportRange(from, to) {
  const start = indiaMidnightUtc(from);
  const end = indiaMidnightUtc(to) + DAY_MS;
  if (end <= start || end - start > 365 * DAY_MS) {
    throw Object.assign(new Error('Choose a date range of up to 365 days'), { status: 400 });
  }
  return [new Date(start).toISOString().slice(0, 23).replace('T', ' '),
    new Date(end).toISOString().slice(0, 23).replace('T', ' ')];
}

export async function universityDeliveryReport(db, { from, to }) {
  const [start, end] = reportRange(from, to);
  const [rows] = await db.execute(`
    SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(u.data, '$.name')), 'Unknown university') AS university,
      l.record_university_id AS university_id,
      COUNT(*) AS total,
      SUM(l.record_status IN ('Success', 'success')) AS success,
      SUM(l.record_status IN ('Duplicate', 'duplicate')) AS duplicate,
      SUM(l.record_status IN ('Fail', 'failed', 'Failed', 'Needs_Review', 'Archive_Error', 'DLL_Blocked', 'Retried')) AS failed
    FROM lms_records l
    LEFT JOIN lms_records u ON u.collection = 'universities' AND u.id = l.record_university_id
    WHERE l.collection = 'leads' AND l.created_at >= ? AND l.created_at < ?
      AND (JSON_EXTRACT(l.data, '$.deleted_at') IS NULL OR JSON_TYPE(JSON_EXTRACT(l.data, '$.deleted_at')) = 'NULL')
    GROUP BY l.record_university_id, university
    ORDER BY total DESC, university ASC`, [start, end]);
  return { from, to, rows: rows.map((row) => ({
    university: row.university, university_id: row.university_id,
    total: Number(row.total), success: Number(row.success), duplicate: Number(row.duplicate),
    failed: Number(row.failed), pending: Number(row.total) - Number(row.success) - Number(row.duplicate) - Number(row.failed),
  })) };
}
