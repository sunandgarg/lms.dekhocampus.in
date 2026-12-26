import { assertFollowupReassignment } from './counsellor-followup-report.mjs';
import { counsellorPushReport } from './counsellor-push-report.mjs';
import { randomUUID } from 'node:crypto';
import { isAdmin } from './access.mjs';

const ID = /^[0-9a-f-]{36}$/i;
const REMARKS = Array.from({ length: 10 }, (_, i) => `remark_${i + 1}`);
const FIELDS = new Set(['status', 'next_follow_up', 'notes', 'alternate_name', 'alternate_email', 'alternate_mobile', ...REMARKS]);
const parse = value => typeof value === 'string' ? JSON.parse(value) : value || {};
async function audit(db, user, lead_id, before, changes) {
  await db.execute("INSERT INTO lms_records(collection,id,data) VALUES('counsellor_work_audit',?,?)", [randomUUID(), JSON.stringify({lead_id, by:user.id, email:user.email, at:new Date().toISOString(), before, changes})]);
}
const STATUSES = new Set(['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled']);
function bad(message, status = 400) { throw Object.assign(new Error(message), { status }); }

const IST = 330 * 60_000;
function overviewRange({ from, to }, today) {
  if (from === undefined && to === undefined) return null;
  for (const date of [from, to]) {
    if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      bad('Choose a valid start and end date');
    }
  }
  if (from > to || to > today) bad('Choose dates in order through today');
  // Audit timestamps are ISO UTC. The exclusive upper bound includes the whole final IST day.
  const start = new Date(Date.parse(from) - IST).toISOString();
  const end = new Date(Date.parse(to) + 86_400_000 - IST).toISOString();
  return { start, end, to, historical: to < today };
}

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
    w.created_at AS work_created_at, l.created_at AS received_at, l.record_email, l.record_mobile, l.data AS lead_data, w.data AS work_data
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

// For each changed field, the first edit after the cutoff holds the value at the cutoff.
// An empty string means the field was explicitly unset, distinct from no later edit.
const RESTORE = `later_edits AS (
  SELECT r.id AS audit_id, JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.lead_id')) AS lead_id,
    JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.at')) AS event_at, f.field_name,
    COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(r.data, CONCAT('$.before.', f.field_name))), 'null'), '') AS old_value,
    COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(r.data, CONCAT('$.changes.', f.field_name))), 'null'), '') AS new_value
  FROM lms_records r CROSS JOIN (
    SELECT 'assigned_to' AS field_name UNION ALL SELECT 'status' UNION ALL SELECT 'next_follow_up'
  ) f
  WHERE r.collection = 'counsellor_work_audit' AND r.created_at >= ?
    AND JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.at')) >= ?
), restore_fields AS (
  SELECT lead_id,
    MAX(CASE WHEN field_name = 'assigned_to' THEN old_value END) AS owner_before,
    MAX(CASE WHEN field_name = 'status' THEN old_value END) AS status_before,
    MAX(CASE WHEN field_name = 'next_follow_up' THEN old_value END) AS due_before
  FROM (
    SELECT lead_id, field_name, old_value,
      ROW_NUMBER() OVER (PARTITION BY lead_id, field_name ORDER BY event_at, audit_id) AS seq
    FROM later_edits WHERE old_value <> new_value
  ) ranked WHERE seq = 1 GROUP BY lead_id
), end_state AS (
  SELECT a.id, NULLIF(COALESCE(r.owner_before, a.owner_id), '') AS owner_id,
    COALESCE(NULLIF(COALESCE(r.status_before, a.stage), ''), 'New') AS stage,
    NULLIF(COALESCE(r.due_before, a.due_date), '') AS due_date
  FROM assignments a LEFT JOIN restore_fields r ON r.lead_id = a.id
  WHERE a.work_created_at < ?
)`;

// Build only the requested streams for drilldowns. Keep each lead once per
// counsellor and metric, even if a caller logs several contacts in the period.
function periodActivity(range, metric) {
  const wanted = key => !metric || metric === key;
  const ctes = [`assignments AS (${ASSIGNMENTS})`];
  const streams = [];
  const params = [];
  const streamParams = [];
  // The insert and audit timestamp are generated together. Use records_created
  // to narrow the scan with a day's padding for clock skew, then compare $.at.
  const sqlDate = (iso, pad = 0) => new Date(Date.parse(iso) + pad * 86_400_000).toISOString().slice(0, 23).replace('T', ' ');
  if (metric !== 'pending') {
    ctes.push(`edits AS (
      SELECT JSON_UNQUOTE(JSON_EXTRACT(data, '$.lead_id')) AS id, JSON_UNQUOTE(JSON_EXTRACT(data, '$.at')) AS event_at,
        JSON_UNQUOTE(JSON_EXTRACT(data, '$.by')) AS actor,
        NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.changes.assigned_to')), 'null') AS new_owner,
        NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.before.assigned_to')), 'null') AS old_owner,
        NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.changes.status')), 'null') AS new_status,
        NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.before.status')), 'null') AS old_status,
        JSON_UNQUOTE(JSON_EXTRACT(data, '$.changes.contact_logged')) IN ('true', '1') AS logged
      FROM lms_records WHERE collection = 'counsellor_work_audit'
        AND created_at >= ? AND created_at < ?
        AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.at')) >= ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.at')) < ?
    )`);
    params.push(sqlDate(range.start, -1), sqlDate(range.end, 1), range.start, range.end);
  }
  if (wanted('assigned')) {
    streams.push(`SELECT id, new_owner AS owner_id, 'assigned' AS kind, event_at FROM edits
      WHERE new_owner IS NOT NULL AND new_owner <> COALESCE(old_owner, '')`);
    // Pronto creates work directly without an assignment audit. The original
    // creator remains on the lead even after another counsellor takes over.
    streams.push(`SELECT id, JSON_UNQUOTE(JSON_EXTRACT(lead_data, '$.extra_data.entered_by')), 'assigned',
        DATE_FORMAT(work_created_at, '%Y-%m-%dT%H:%i:%s.%fZ')
      FROM assignments WHERE work_created_at >= ? AND work_created_at < ?
        AND JSON_UNQUOTE(JSON_EXTRACT(lead_data, '$.connection_name')) = 'Counsellor entry'`);
    streamParams.push(sqlDate(range.start), sqlDate(range.end));
  }
  if (wanted('contacted')) {
    streams.push(`SELECT id, actor AS owner_id, 'contacted' AS kind, event_at FROM edits
      WHERE logged OR (new_status <> 'New' AND new_status <> COALESCE(old_status, 'New'))`);
  }
  if (wanted('interested')) {
    streams.push(`SELECT id, actor AS owner_id, 'interested' AS kind, event_at FROM edits
      WHERE new_status = 'Interested' AND COALESCE(old_status, 'New') <> 'Interested'`);
  }
  if (wanted('pending')) {
    if (range.historical) {
      ctes.push(RESTORE);
      params.push(sqlDate(range.end, -1), range.end, sqlDate(range.end));
    }
    streams.push(`SELECT id, owner_id, 'pending' AS kind, NULL AS event_at
      FROM ${range.historical ? 'end_state' : 'assignments'} WHERE ${METRICS.pending}`);
    streamParams.push(range.to);
  }
  ctes.push(`activity AS (
    SELECT id, owner_id, kind, MAX(event_at) AS activity_at
    FROM (${streams.join('\nUNION ALL\n')}) events GROUP BY id, owner_id, kind
  )`);
  return { prefix: `WITH ${ctes.join(',\n')}`, params: [...params, ...streamParams] };
}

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

async function currentWorkload(db, user, input) {
  if (!isAdmin(user)) bad('Only admins can view the current workload', 403);
  const today = new Date(Date.now() + IST).toISOString().slice(0, 10);
  const nextWeek = new Date(Date.parse(today) + 7 * 86_400_000).toISOString().slice(0, 10);
  const open = "stage NOT IN ('Enrolled', 'Not interested')";
  // These predicates serve both the counters and drilldowns. Report date filters
  // do not apply: this view always follows the current owner and current state.
  const metrics = {
    assigned: { where: '1 = 1', params: [] },
    new: { where: "stage = 'New'", params: [] },
    overdue: { where: `${open} AND due_date < ?`, params: [today] },
    today: { where: `${open} AND due_date = ?`, params: [today] },
    upcoming: { where: `${open} AND due_date > ? AND due_date <= ?`, params: [today, nextWeek] },
    undated: { where: "stage = 'Follow up' AND due_date IS NULL", params: [] },
  };
  if (input.action === 'workload') {
    const counts = Object.entries(metrics).map(([key, metric]) =>
      `COUNT(CASE WHEN ${metric.where} THEN 1 END) AS \`${key}\``).join(',\n');
    const columns = Object.keys(metrics).map(key => `COALESCE(t.\`${key}\`, 0) AS \`${key}\``).join(', ');
    const [counsellors] = await db.execute(`WITH assignments AS (${ASSIGNMENTS}), totals AS (
      SELECT owner_id, ${counts} FROM assignments GROUP BY owner_id
    ) SELECT team.*, ${columns} FROM (${TEAM}) team LEFT JOIN totals t ON t.owner_id = team.id
      ORDER BY team.full_name, team.email, team.id`, Object.values(metrics).flatMap(metric => metric.params));
    return { as_of: today, today, counsellors };
  }

  const { assigned_to, metric } = input;
  if (assigned_to !== 'all' && (typeof assigned_to !== 'string' || !ID.test(assigned_to))) bad('Select a counsellor');
  if (typeof metric !== 'string' || !Object.hasOwn(metrics, metric)) bad('Select a valid metric');
  const page = Math.max(0, Math.min(100000, Number.parseInt(input.page, 10) || 0));
  const size = Math.max(1, Math.min(100, Number.parseInt(input.size, 10) || 25));
  const search = String(input.search || '').trim().slice(0, 100);
  const params = [...metrics[metric].params];
  let base = `FROM (${ASSIGNMENTS}) a JOIN (${TEAM}) team ON team.id = a.owner_id
    WHERE (${metrics[metric].where})`;
  if (assigned_to !== 'all') { base += ' AND team.id = ?'; params.push(assigned_to); }
  if (search) {
    base += ` AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(a.lead_data, '$.name'))) LIKE LOWER(?) ESCAPE '!'
      OR LOWER(a.record_email) LIKE LOWER(?) ESCAPE '!' OR a.record_mobile LIKE ? ESCAPE '!')`;
    params.push(...Array(3).fill(`%${search.replace(/[!%_]/g, '!$&')}%`));
  }
  const order = ['overdue', 'today', 'upcoming'].includes(metric)
    ? 'a.due_date, a.received_at DESC, a.id DESC'
    : metric === 'undated' ? 'a.work_created_at, a.received_at, a.id' : 'a.received_at DESC, a.id DESC';
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total ${base}`, params);
  const [rows] = await db.execute(`SELECT a.id, a.received_at, a.owner_id, a.stage, a.due_date, a.lead_data, a.work_data
    ${base} ORDER BY ${order} LIMIT ${size} OFFSET ${page * size}`, params);
  return { as_of: today, today, total, rows: rows.map(row => {
    const lead = parse(row.lead_data);
    return {
      id: row.id, counsellor_id: row.owner_id, received_at: row.received_at,
      lead: Object.fromEntries(['name', 'email', 'mobile', 'city', 'course'].map(key => [key, lead[key] || ''])),
      work: { status: row.stage, next_follow_up: row.due_date },
      latest_remark: latestRemark(parse(row.work_data)),
    };
  }) };
}

async function teamOverview(db, user, input) {
  if (!isAdmin(user)) bad('Only admins can view the team overview', 403);
  const today = new Date(Date.now() + IST).toISOString().slice(0, 10);
  const range = overviewRange(input, today);
  const as_of = range?.to || today;
  if (input.action === 'overview') {
    const { prefix, params } = range ? periodActivity(range) : { prefix: `WITH assignments AS (${ASSIGNMENTS})`, params: [today] };
    const totals = range ? `
      SELECT e.owner_id, COUNT(CASE WHEN e.kind = 'assigned' THEN 1 END) AS assigned,
        COUNT(CASE WHEN e.kind = 'contacted' THEN 1 END) AS contacted,
        COUNT(CASE WHEN e.kind = 'interested' THEN 1 END) AS interested,
        COUNT(CASE WHEN e.kind = 'pending' THEN 1 END) AS pending
      FROM activity e JOIN assignments a ON a.id = e.id GROUP BY e.owner_id` : `
      SELECT owner_id, COUNT(*) AS assigned,
        COUNT(CASE WHEN ${METRICS.contacted} THEN 1 END) AS contacted,
        COUNT(CASE WHEN ${METRICS.interested} THEN 1 END) AS interested,
        COUNT(CASE WHEN ${METRICS.pending} THEN 1 END) AS pending
      FROM assignments GROUP BY owner_id`;
    const [counsellors] = await db.execute(`${prefix}, totals AS (${totals})
    SELECT team.*, COALESCE(t.assigned, 0) AS assigned, COALESCE(t.contacted, 0) AS contacted,
      COALESCE(t.interested, 0) AS interested, COALESCE(t.pending, 0) AS pending
    FROM (${TEAM}) team LEFT JOIN totals t ON t.owner_id = team.id
    ORDER BY team.full_name, team.email`, params);
    return { counsellors, as_of };
  }

  const { assigned_to, metric } = input;
  if (assigned_to !== 'all' && (typeof assigned_to !== 'string' || !ID.test(assigned_to))) bad('Select a counsellor');
  if (typeof metric !== 'string' || !Object.hasOwn(METRICS, metric)) bad('Select a valid metric');
  const page = Math.max(0, Math.min(100000, Number.parseInt(input.page, 10) || 0));
  const size = Math.max(1, Math.min(100, Number.parseInt(input.size, 10) || 25));
  const search = String(input.search || '').trim().slice(0, 100);
  const { prefix, params } = range ? periodActivity(range, metric) : { prefix: '', params: [] };
  const snapshot = range?.historical && metric === 'pending';
  let base = range
    ? `FROM activity e JOIN assignments a ON a.id = e.id
      ${snapshot ? 'JOIN end_state s ON s.id = e.id' : ''} JOIN (${TEAM}) team ON team.id = e.owner_id WHERE 1 = 1`
    : `FROM (${ASSIGNMENTS}) a JOIN (${TEAM}) team ON team.id = a.owner_id WHERE (${METRICS[metric]})`;
  if (!range && metric === 'pending') params.push(today);
  if (assigned_to !== 'all') { base += ' AND team.id = ?'; params.push(assigned_to); }
  if (search) {
    base += ` AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(a.lead_data, '$.name'))) LIKE LOWER(?) ESCAPE '!'
      OR LOWER(a.record_email) LIKE LOWER(?) ESCAPE '!' OR a.record_mobile LIKE ? ESCAPE '!')`;
    params.push(...Array(3).fill(`%${search.replace(/[!%_]/g, '!$&')}%`));
  }
  let rows, total;
  if (range) {
    // Share one filtered set between the count and the page. Only read the full
    // work and contact documents for the requested page.
    const state = snapshot ? 's' : 'a';
    const order = metric === 'pending' ? 'due_date IS NULL, due_date' : 'activity_at DESC';
    const sort = `${order}, received_at DESC, id DESC, owner_id`;
    const [result] = await db.execute(`${prefix}, matches AS (
      SELECT a.id, a.received_at, e.owner_id, e.activity_at, ${state}.stage, ${state}.due_date ${base}
    ), page_rows AS (
      SELECT * FROM matches ORDER BY ${sort} LIMIT ${size} OFFSET ${page * size}
    )
    SELECT p.*, t.total, (SELECT l.data FROM lms_records l WHERE l.collection = 'inbound_leads' AND l.id = p.id) AS lead_data,
      (SELECT w.data FROM lms_records w WHERE w.collection = 'counsellor_work' AND w.id = p.id) AS work_data
    FROM (SELECT COUNT(*) AS total FROM matches) t LEFT JOIN page_rows p ON 1 = 1
    ORDER BY ${sort}`, params);
    total = result[0].total;
    rows = result.filter(row => row.id);
  } else {
    const order = metric === 'pending' ? 'a.due_date IS NULL, a.due_date, ' : '';
    [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total ${base}`, params);
    [rows] = await db.execute(`SELECT a.id, a.received_at, a.owner_id, a.stage, a.due_date, a.lead_data, a.work_data
      ${base} ORDER BY ${order}a.received_at DESC, a.id DESC LIMIT ${size} OFFSET ${page * size}`, params);
  }
  return { total, as_of, rows: rows.map(row => {
    const lead = parse(row.lead_data);
    return {
      id: row.id, received_at: row.received_at, counsellor_id: row.owner_id,
      ...(range && { activity_at: row.activity_at ? new Date(row.activity_at).toISOString() : null }),
      lead: Object.fromEntries(['name', 'email', 'mobile', 'state', 'city', 'course', 'source', 'campaign'].map(key => [key, lead[key] || ''])),
      work: { status: row.stage, next_follow_up: row.due_date },
      latest_remark: latestRemark(parse(row.work_data)),
    };
  }) };
}

export async function counsellorSheet(db, user, input = {}) {
  if (input.action === 'push_overview' || input.action === 'push_leads' || input.action === 'followup_report') return counsellorPushReport(db,user,input);
  if (input.action === 'workload' || input.action === 'workload_leads') return currentWorkload(db, user, input);
  if (input.action === 'overview' || input.action === 'overview_leads') return teamOverview(db, user, input);
  if (input.action === 'users') {
    if (!isAdmin(user)) bad('Only admins can view counsellors', 403);
    const [users] = await db.execute("SELECT u.id,u.email,u.full_name FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.is_approved = 1 ORDER BY u.full_name,u.email");
    return { users };
  }
  if (input.action === 'assign_many' || input.action === 'reassign_followups') {
    if (!isAdmin(user)) bad('Only admins can assign leads', 403);
    const reassign = input.action === 'reassign_followups';
    if (input.assignment_bucket !== undefined && !['recovery','bulk'].includes(input.assignment_bucket)) bad('Choose a valid counsellor tab');
    if (reassign && input.assignment_bucket !== undefined) bad('Follow-up reassignment keeps its existing tab');
    if(reassign && (!Array.isArray(input.followups)||!input.followups.length||input.followups.length>100||input.followups.some(row=>!row||!ID.test(row.lead_id||'')||(row.university_id!==''&&!ID.test(row.university_id||'')))||!['unassigned'].includes(input.assigned_from)&&!ID.test(input.assigned_from||''))) bad('Select up to 100 valid follow-ups');
    if(reassign && (!ID.test(input.assigned_to||'')||input.assigned_to===input.assigned_from||input.request_alternate_details)) bad('Choose another counsellor');
    const ids = reassign ? [...new Set(input.followups.map(row=>row.lead_id))] : input.lead_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => !ID.test(id)) || new Set(ids).size !== ids.length) bad('Select up to 100 valid leads');
    if (input.assigned_to !== null && !ID.test(input.assigned_to || '')) bad('Invalid counsellor');
    if (input.assigned_to !== null) {
      const [assignees] = await db.execute("SELECT u.id FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.id = ? AND u.is_approved = 1", [input.assigned_to]);
      if (!assignees.length) bad('Counsellor not found');
    }
    const targets = input.failure_targets || [];
    if (!Array.isArray(targets) || targets.length > 1000 || targets.some(target => !target || !ids.includes(target.lead_id) || !ID.test(target.university_id || '') || ['university','reason','status','retry_at'].some(key => typeof target[key] !== 'string' || target[key].length > (key === 'reason' ? 4000 : 254)))) bad('Invalid failed-university follow-up');
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [valid] = await connection.execute(`SELECT id FROM lms_records WHERE collection = 'inbound_leads' AND id IN (${ids.map(() => '?').join(',')}) AND JSON_EXTRACT(data, '$.deleted_at') IS NULL FOR UPDATE`, ids);
      if (valid.length !== ids.length) bad('One or more leads are unavailable', 404);
      if(reassign) await assertFollowupReassignment(connection,input.followups,input.assigned_from);
      const now = new Date().toISOString();
      const followUp = input.request_alternate_details === true ? { follow_up_request: 'Confirm the student’s genuine details or collect alternate contact details after a failed university delivery.', follow_up_requested_at: now, follow_up_requested_by: user.email || user.id } : {};

      for (const id of ids) {
        const perLead = input.request_alternate_details === true ? { ...followUp, follow_up_targets: JSON.stringify(targets.filter(target => target.lead_id === id)) } : {};
        const assignmentBucket = reassign ? {} : { assignment_bucket: input.assignment_bucket ?? (input.request_alternate_details === true ? 'recovery' : 'bulk') };
        const patch = JSON.stringify({ ...assignmentBucket, assigned_to: input.assigned_to, updated_by: user.id, updated_at: now, ...perLead });
        const [old] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [id]);
        await audit(connection,user,id,{assigned_to:parse(old[0]?.data).assigned_to||null,assignment_bucket:parse(old[0]?.data).assignment_bucket||null},{...assignmentBucket,assigned_to:input.assigned_to,...perLead});
        await connection.execute("INSERT INTO lms_records (collection,id,data) VALUES ('counsellor_work',?,?) ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, VALUES(data))", [id, patch]);
      }
      await connection.commit();
      return { assigned: ids.length };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  if (input.action === 'update') {
    if (!ID.test(input.lead_id || '')) bad('Invalid lead');
    const logContact = input.changes?.contact_logged === true && Object.keys(input.changes).length === 1;
    const changes = logContact ? {} : input.changes;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
        (!logContact && !Object.keys(changes).length) || Object.keys(changes).some((key) => !FIELDS.has(key) && key !== 'assigned_to')) bad('Invalid changes');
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
    for (const key of ['alternate_name','alternate_email','alternate_mobile']) if (key in changes && (typeof changes[key] !== 'string' || changes[key].length > 254)) bad('Alternate details must be text under 254 characters');
    for (const key of REMARKS) if (key in changes && (typeof changes[key] !== 'string' || changes[key].length > 2000)) bad('Each remark must be under 2000 characters');
    const connection = await db.getConnection();
    try {
    await connection.beginTransaction();
    const [leads] = await connection.execute("SELECT id FROM lms_records WHERE collection = 'inbound_leads' AND id = ? AND JSON_EXTRACT(data, '$.deleted_at') IS NULL FOR UPDATE", [input.lead_id]);
    if (!leads.length) bad('Lead not found', 404);
    const [existing] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?", [input.lead_id]);
    const previous = parse(existing[0]?.data);
    if ((logContact || !isAdmin(user)) && previous.assigned_to !== user.id) bad('This lead is not assigned to you', 403);
    if (logContact && (previous.status || 'New') === 'New') changes.status = 'Contacted';
    const before = Object.fromEntries(Object.keys(changes).map(key => [key, previous[key] ?? null]));
    await audit(connection, user, input.lead_id, before, logContact ? { ...changes, contact_logged: true } : changes);
    if (logContact && !changes.status) {
      await connection.commit();
      return { ok: true, work: previous };
    }
    const data = { ...changes, updated_by: user.id, updated_at: new Date().toISOString() };
    for (const key of REMARKS) if (key in changes) { data[`${key}_by`] = user.email || user.id; data[`${key}_at`] = data.updated_at; }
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
  if (input.bucket !== undefined && !['recovery','bulk',''].includes(input.bucket)) bad('Invalid lead tab');
  if (input.bucket) {
    const bucket = `COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assignment_bucket')), 'null'), CASE WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.follow_up_request')), 'null'), '') <> '' THEN 'recovery' ELSE 'bulk' END)`;
    where += ` AND ${bucket} = ?`; params.push(input.bucket);
  }
  if (input.lead_id !== undefined) {
    if (typeof input.lead_id !== 'string' || !ID.test(input.lead_id)) bad('Invalid lead');
    where += ' AND l.id = ?'; params.push(input.lead_id);
  }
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
  // Rank inside the authorized, filtered set and before pagination. Missing
  // contacts stay separate; neither a shared email nor a shared phone alone merges leads.
  const email = "LOWER(TRIM(COALESCE(l.record_email, '')))";
  const mobile = "TRIM(COALESCE(l.record_mobile, ''))";
  const ranked = `SELECT l.id, l.created_at received_at, l.data AS lead_data, w.data AS work_data,
    ROW_NUMBER() OVER (PARTITION BY
      CASE WHEN ${email} <> '' AND ${mobile} <> '' THEN ${email} ELSE l.id END,
      CASE WHEN ${email} <> '' AND ${mobile} <> '' THEN ${mobile} ELSE l.id END
      ORDER BY l.created_at DESC, l.id DESC) AS contact_rank ${base}`;
  const unique = `FROM (${ranked}) contacts WHERE contact_rank = 1`;
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) total ${unique}`, params);
  const [rows] = await db.execute(`SELECT id, received_at, lead_data, work_data ${unique} ORDER BY received_at DESC,id DESC LIMIT ${size} OFFSET ${page * size}`, params);
  const [users] = isAdmin(user) ? await db.execute("SELECT u.id,u.email,u.full_name FROM lms_users u JOIN lms_records p ON p.collection = 'user_permissions' AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.user_id')) = u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data, '$.permission')) = 'crm.counsellor' WHERE u.is_approved = 1 ORDER BY u.full_name,u.email") : [[]];
  return { total, users, rows: rows.map((row) => ({ id: row.id, received_at: row.received_at,
    lead: isAdmin(user) ? parse(row.lead_data) : Object.fromEntries(['name', 'email', 'mobile', 'state', 'city', 'course', 'source', 'campaign']
      .map((field) => [field, parse(row.lead_data)?.[field] || ''])),
    work: parse(row.work_data) })) };
}
