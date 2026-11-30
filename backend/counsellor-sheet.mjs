import { maskContactData } from './mask-contact.mjs';
import { isAdmin } from './access.mjs';

const ID = /^[0-9a-f-]{36}$/i;
const FIELDS = new Set(['status', 'next_follow_up', 'notes']);
const STATUSES = new Set(['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled']);
function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }

export async function counsellorSheet(db, user, input = {}) {
  if (input.action === 'update') {
    if (!ID.test(input.lead_id || '')) bad('Invalid lead');
    const changes = input.changes;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
        !Object.keys(changes).length || Object.keys(changes).some((key) => !FIELDS.has(key) && key !== 'assigned_to')) bad('Invalid changes');
    if ('assigned_to' in changes && !isAdmin(user)) bad('Only admins can assign leads', 403);
    if ('assigned_to' in changes && changes.assigned_to !== null) {
      if (!ID.test(changes.assigned_to)) bad('Invalid counsellor');
      const [assignees] = await db.execute('SELECT id FROM lms_users WHERE id = ? AND is_approved = 1', [changes.assigned_to]);
      if (!assignees.length) bad('Counsellor not found');
    }
    if ('status' in changes && !STATUSES.has(changes.status)) bad('Invalid status');
    if ('notes' in changes && (typeof changes.notes !== 'string' || changes.notes.length > 2000)) bad('Notes must be under 2000 characters');
    if ('next_follow_up' in changes && changes.next_follow_up !== null &&
        (typeof changes.next_follow_up !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(changes.next_follow_up))) bad('Invalid follow-up date');
    const [leads] = await db.execute("SELECT id FROM lms_records WHERE collection = 'inbound_leads' AND id = ? AND JSON_EXTRACT(data, '$.deleted_at') IS NULL", [input.lead_id]);
    if (!leads.length) bad('Lead not found', 404);
    const [existing] = await db.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [input.lead_id]);
    const previous = existing[0]?.data || {};
    if (!isAdmin(user) && previous.assigned_to !== user.id) bad('This lead is not assigned to you', 403);
    const data = { ...changes, updated_by: user.id, updated_at: new Date().toISOString() };
    await db.execute("INSERT INTO lms_records (collection,id,data) VALUES ('counsellor_work',?,?) ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, VALUES(data))", [input.lead_id, JSON.stringify(data)]);
    return { ok: true };
  }
  const page = Math.max(0, Math.min(100000, Number.parseInt(input.page, 10) || 0));
  const size = Math.max(10, Math.min(100, Number.parseInt(input.size, 10) || 25));
  const search = String(input.search || '').trim().slice(0, 100);
  const params = [];
  let where = "WHERE l.collection = 'inbound_leads' AND JSON_EXTRACT(l.data, '$.deleted_at') IS NULL";
  if (!isAdmin(user)) { where += " AND JSON_UNQUOTE(JSON_EXTRACT(w.data, '$.assigned_to')) = ?"; params.push(user.id); }
  if (search) {
    where += " AND (JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.name')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.email')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.mobile')) LIKE ?)";
    params.push(...Array(3).fill(`%${search}%`));
  }
  const base = `FROM lms_records l LEFT JOIN lms_records w ON w.collection = 'counsellor_work' AND w.id = l.id ${where}`;
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) total ${base}`, params);
  const [rows] = await db.execute(`SELECT l.id, l.data AS lead_data, w.data AS work_data ${base} ORDER BY l.created_at DESC LIMIT ${size} OFFSET ${page * size}`, params);
  const [users] = isAdmin(user) ? await db.execute('SELECT id,email,full_name FROM lms_users WHERE is_approved = 1 ORDER BY full_name,email') : [[]];
  return { total, users, rows: rows.map((row) => ({ id: row.id, lead: isAdmin(user) ? row.lead_data : maskContactData(row.lead_data), work: isAdmin(user) ? row.work_data || {} : maskContactData(row.work_data || {}) })) };
}
