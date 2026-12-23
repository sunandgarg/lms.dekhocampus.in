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

// The current assignment owns the lead, regardless of who entered its previous remarks.
// EXISTS keeps duplicate permission records from multiplying leads or counsellor rows.
const TEAM = `SELECT u.id, u.full_name, u.email FROM lms_users u
  WHERE u.is_approved = 1 AND EXISTS (
    SELECT 1 FROM lms_records p WHERE p.collection = 'user_permissions'
      AND p.record_user_id = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor'
  )`;
const ASSIGNMENTS = `SELECT w.id, JSON_UNQUOTE(JSON_EXTRACT(w.data, '$.assigned_to')) AS owner_id,
    COALESCE(w.record_status, 'New') AS stage,
    NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.data, '$.next_follow_up')), 'null'), '') AS due_date,
    l.created_at AS received_at, l.record_email, l.record_mobile, l.data AS lead_data, w.data AS work_data
  FROM lms_records w JOIN lms_records l ON l.collection = 'inbound_leads' AND l.id = w.id
  WHERE w.collection = 'counsellor_work' AND JSON_EXTRACT(l.data, '$.deleted_at') IS NULL
    AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.data, '$.extra_data.is_test_lead')), 'false') NOT IN ('true', '1')`;
const METRICS = {
  assigned: '1 = 1',
  contacted: "stage IN ('Contacted', 'Interested', 'Follow up', 'Enrolled', 'Not interested')",
  interested: "stage = 'Interested'",
  pending: `stage NOT IN ('Enrolled', 'Not interested')
    AND (due_date <= ? OR (due_date IS NULL AND stage = 'Follow up'))`,
};

function latestRemark(work) {
  let latest = null;
  let latestTime = -Infinity;
  for (const [i, key] of REMARKS.entries()) {
    const text = work[key]?.trim();
    if (!text) continue;
    const time = Date.parse(work[`${key}_at`]);
    const rank = Number.isFinite(time) ? time : -Infinity;
    if (rank < latestTime) continue;
    latestTime = rank;
    latest = { text, number: i + 1, by: work[`${key}_by`] || null, at: Number.isFinite(time) ? work[`${key}_at`] : null };
  }
  // Legacy notes have no reliable author or date. updated_at can be a reassignment.
  return latest || (work.notes?.trim() ? { text: work.notes.trim(), number: null, by: null, at: null } : null);
}

async function teamOverview(db, user, input) {
  if (!isAdmin(user)) bad('Only admins can view the team overview', 403);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (input.action === 'overview') {
    const [counsellors] = await db.execute(`WITH assignments AS (${ASSIGNMENTS}), totals AS (
      SELECT owner_id, COUNT(*) AS assigned,
        COUNT(CASE WHEN ${METRICS.contacted} THEN 1 END) AS contacted,
        COUNT(CASE WHEN ${METRICS.interested} THEN 1 END) AS interested,
        COUNT(CASE WHEN ${METRICS.pending} THEN 1 END) AS pending
      FROM assignments GROUP BY owner_id
    )
    SELECT team.*, COALESCE(t.assigned, 0) AS assigned, COALESCE(t.contacted, 0) AS contacted,
      COALESCE(t.interested, 0) AS interested, COALESCE(t.pending, 0) AS pending
    FROM (${TEAM}) team LEFT JOIN totals t ON t.owner_id = team.id
    ORDER BY team.full_name, team.email`, [today]);
    return { counsellors, as_of: today };
  }

  const { assigned_to, metric } = input;
  if (assigned_to !== 'all' && (typeof assigned_to !== 'string' || !ID.test(assigned_to))) bad('Select a counsellor');
  if (typeof metric !== 'string' || !Object.hasOwn(METRICS, metric)) bad('Select a valid metric');
  const page = Math.max(0, Math.min(100000, Number.parseInt(input.page, 10) || 0));
  const size = Math.max(1, Math.min(100, Number.parseInt(input.size, 10) || 25));
  const search = String(input.search || '').trim().slice(0, 100);
  const params = [];
  let base = `FROM (${ASSIGNMENTS}) a JOIN (${TEAM}) team ON team.id = a.owner_id WHERE (${METRICS[metric]})`;
  if (metric === 'pending') params.push(today);
  if (assigned_to !== 'all') { base += ' AND a.owner_id = ?'; params.push(assigned_to); }
  if (search) {
    base += ` AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(a.lead_data, '$.name'))) LIKE LOWER(?) ESCAPE '!'
      OR LOWER(a.record_email) LIKE LOWER(?) ESCAPE '!' OR a.record_mobile LIKE ? ESCAPE '!')`;
    params.push(...Array(3).fill(`%${search.replace(/[!%_]/g, '!$&')}%`));
  }
  const order = metric === 'pending' ? 'a.due_date IS NULL, a.due_date, ' : '';
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total ${base}`, params);
  const [rows] = await db.execute(`SELECT a.id, a.received_at, a.owner_id, a.stage, a.due_date, a.lead_data, a.work_data
    ${base} ORDER BY ${order}a.received_at DESC, a.id DESC LIMIT ${size} OFFSET ${page * size}`, params);
  return { total, as_of: today, rows: rows.map(row => {
    const lead = parse(row.lead_data);
    return {
      id: row.id, received_at: row.received_at, counsellor_id: row.owner_id,
      lead: Object.fromEntries(['name', 'email', 'mobile', 'city', 'course', 'source', 'campaign'].map(key => [key, lead[key] || ''])),
      work: { status: row.stage, next_follow_up: row.due_date },
      latest_remark: latestRemark(parse(row.work_data)),
    };
  }) };
}

export async function counsellorSheet(db, user, input = {}) {
  if (input.action === 'overview' || input.action === 'overview_leads') return teamOverview(db, user, input);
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
