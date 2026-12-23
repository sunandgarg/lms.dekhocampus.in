import { randomUUID } from 'node:crypto';
import { isAdmin } from './access.mjs';

const ID = /^[0-9a-f-]{36}$/i;
const REMARKS = Array.from({ length: 10 }, (_, i) => `remark_${i + 1}`);
const FIELDS = new Set(['status', 'next_follow_up', 'notes', ...REMARKS]);
const parse = value => typeof value === 'string' ? JSON.parse(value) : value || {};
async function audit(db, user, lead_id, before, changes) {
  await db.execute("INSERT INTO lms_records(collection,id,data) VALUES('counsellor_work_audit',?,?)", [randomUUID(), JSON.stringify({lead_id, by:user.id, email:user.email, at:new Date().toISOString(), before, changes})]);
}
const STATUSES = new Set(['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled']);
function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }

export async function counsellorSheet(db, user, input = {}) {
  if (input.action === 'users') {
    if (!isAdmin(user)) bad('Only admins can view counsellors', 403);
    const [users] = await db.execute("SELECT u.id,u.email,u.full_name FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.is_approved = 1 ORDER BY u.full_name,u.email");
    return { users };
  }
  if (input.action === 'assign_many') {
    if (!isAdmin(user)) bad('Only admins can assign leads', 403);
    const ids = input.lead_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => !ID.test(id)) || new Set(ids).size !== ids.length) bad('Select up to 100 valid leads');
    if (input.assigned_to !== null && !ID.test(input.assigned_to || '')) bad('Invalid counsellor');
    if (input.assigned_to !== null) {
      const [assignees] = await db.execute("SELECT u.id FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.id = ? AND u.is_approved = 1", [input.assigned_to]);
      if (!assignees.length) bad('Counsellor not found');
    }
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [valid] = await connection.execute(`SELECT id FROM lms_records WHERE collection = 'inbound_leads' AND id IN (${ids.map(() => '?').join(',')}) AND JSON_EXTRACT(data, '$.deleted_at') IS NULL FOR UPDATE`, ids);
      if (valid.length !== ids.length) bad('One or more leads are unavailable', 404);
      const patch = JSON.stringify({ assigned_to: input.assigned_to, updated_by: user.id, updated_at: new Date().toISOString() });
      for (const id of ids) {
        const [old] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [id]);
        await audit(connection,user,id,{assigned_to:parse(old[0]?.data).assigned_to||null},{assigned_to:input.assigned_to});
        await connection.execute("INSERT INTO lms_records (collection,id,data) VALUES ('counsellor_work',?,?) ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, VALUES(data))", [id, patch]);
      }
      await connection.commit();
      return { assigned: ids.length };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  if (input.action === 'update') {
    if (!ID.test(input.lead_id || '')) bad('Invalid lead');
    const changes = input.changes;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
        !Object.keys(changes).length || Object.keys(changes).some((key) => !FIELDS.has(key) && key !== 'assigned_to')) bad('Invalid changes');
    if ('assigned_to' in changes && !isAdmin(user)) bad('Only admins can assign leads', 403);
    if ('assigned_to' in changes && changes.assigned_to !== null) {
      if (!ID.test(changes.assigned_to)) bad('Invalid counsellor');
      const [assignees] = await db.execute("SELECT u.id FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.id = ? AND u.is_approved = 1", [changes.assigned_to]);
      if (!assignees.length) bad('Counsellor not found');
    }
    if ('status' in changes && !STATUSES.has(changes.status)) bad('Invalid status');
    if ('notes' in changes && (typeof changes.notes !== 'string' || changes.notes.length > 2000)) bad('Notes must be under 2000 characters');
    if ('next_follow_up' in changes && changes.next_follow_up !== null &&
        (typeof changes.next_follow_up !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(changes.next_follow_up))) bad('Invalid follow-up date');
    for (const key of REMARKS) if (key in changes && (typeof changes[key] !== 'string' || changes[key].length > 2000)) bad('Each remark must be under 2000 characters');
    const connection = await db.getConnection();
    try {
    await connection.beginTransaction();
    const [leads] = await connection.execute("SELECT id FROM lms_records WHERE collection = 'inbound_leads' AND id = ? AND JSON_EXTRACT(data, '$.deleted_at') IS NULL FOR UPDATE", [input.lead_id]);
    if (!leads.length) bad('Lead not found', 404);
    const [existing] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [input.lead_id]);
    const previous = parse(existing[0]?.data);
    if (!isAdmin(user) && previous.assigned_to !== user.id) bad('This lead is not assigned to you', 403);
    const data = { ...changes, updated_by: user.id, updated_at: new Date().toISOString() };
    for (const key of REMARKS) if (key in changes) { data[`${key}_by`] = user.email || user.id; data[`${key}_at`] = data.updated_at; }
    await audit(connection,user,input.lead_id,Object.fromEntries(Object.keys(changes).map(key=>[key,previous[key]??null])),changes);
    await connection.execute("INSERT INTO lms_records (collection,id,data) VALUES ('counsellor_work',?,?) ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, VALUES(data))", [input.lead_id, JSON.stringify(data)]);
    await connection.commit();
    return { ok: true, work: { ...previous, ...data } };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  const page = Math.max(0, Math.min(100000, Number.parseInt(input.page, 10) || 0));
  const size = Math.max(10, Math.min(100, Number.parseInt(input.size, 10) || 25));
  const search = String(input.search || '').trim().slice(0, 100);
  const params = [];
  let where = "WHERE l.collection = 'inbound_leads' AND JSON_EXTRACT(l.data, '$.deleted_at') IS NULL";
  if (!isAdmin(user)) { where += " AND JSON_UNQUOTE(JSON_EXTRACT(w.data, '$.assigned_to')) = ?"; params.push(user.id); }
  if (input.status) {
    if (!STATUSES.has(input.status)) bad('Invalid status');
    where += " AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(w.data, '$.status')), 'New') = ?"; params.push(input.status);
  }
  if (isAdmin(user) && input.assigned_to) {
    if (input.assigned_to === 'unassigned') where += " AND (JSON_EXTRACT(w.data,'$.assigned_to') IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to')) = 'null')";
    else { if (!ID.test(input.assigned_to)) bad('Invalid counsellor'); where += " AND JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to')) = ?"; params.push(input.assigned_to); }
  }
  if (input.due === 'yes') where += " AND JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.next_follow_up')) <= DATE_FORMAT(UTC_TIMESTAMP() + INTERVAL 330 MINUTE,'%Y-%m-%d') AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.status')),'New') NOT IN ('Enrolled','Not interested')";
  if (search) {
    where += " AND (JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.name')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.email')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.mobile')) LIKE ?)";
    params.push(...Array(3).fill(`%${search}%`));
  }
  const base = `FROM lms_records l LEFT JOIN lms_records w ON w.collection = 'counsellor_work' AND w.id = l.id ${where}`;
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) total ${base}`, params);
  const [rows] = await db.execute(`SELECT l.id,l.created_at received_at, l.data AS lead_data, w.data AS work_data ${base} ORDER BY l.created_at DESC,l.id DESC LIMIT ${size} OFFSET ${page * size}`, params);
  const [users] = isAdmin(user) ? await db.execute("SELECT u.id,u.email,u.full_name FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.is_approved = 1 ORDER BY u.full_name,u.email") : [[]];
  return { total, users, rows: rows.map((row) => ({ id: row.id, received_at: row.received_at,
    lead: isAdmin(user) ? parse(row.lead_data) : Object.fromEntries(['name', 'email', 'mobile', 'city', 'course', 'source', 'campaign']
      .map((field) => [field, parse(row.lead_data)?.[field] || ''])),
    work: parse(row.work_data) })) };
}
