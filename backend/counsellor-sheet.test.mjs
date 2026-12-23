import test from 'node:test';
import assert from 'node:assert/strict';
import { counsellorSheet } from './counsellor-sheet.mjs';

const leadId = '11111111-1111-4111-8111-111111111111';
const user = { id: '22222222-2222-4222-8222-222222222222', role: 'user' };

test('normal users cannot assign leads or edit unassigned leads', async () => {
  const connection = { execute: async (sql) => sql.includes("collection = 'inbound_leads'") ? [[{ id: leadId }]] : [[]], beginTransaction:async()=>{}, rollback:async()=>{}, release:()=>{} };
  const db = { ...connection, getConnection: async()=>connection };
  await assert.rejects(counsellorSheet(db, user, { action: 'update', lead_id: leadId, changes: { assigned_to: user.id } }), { status: 403 });
  await assert.rejects(counsellorSheet(db, user, { action: 'update', lead_id: leadId, changes: { notes: 'Call tomorrow' } }), { status: 403 });
});

test('counsellor sheet includes only assigned rows with contact details', async () => {
  const queries = [];
  const db = { execute: async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*)')) return [[{ total: 1 }]];
    return [[{ id: leadId, lead_data: { name: 'Test', email: 'person@example.com', mobile: '9876543210', extra_data: { secret: 'hidden' } }, work_data: { assigned_to: user.id } }]];
  } };
  const result = await counsellorSheet(db, user);
  assert.match(queries[1].sql, /AS lead_data, w\.data AS work_data/);
  assert.match(queries[0].sql, /assigned_to/);
  assert.match(queries[1].sql, /ORDER BY l.created_at DESC,l.id DESC/);
  assert.equal(queries[0].params[0], user.id);
  assert.equal(result.rows[0].lead.email, 'person@example.com');
  assert.equal(result.rows[0].lead.extra_data, undefined);
});

test('admin sheet returns a populated row and counsellor choices for assignment', async () => {
  const db = { execute: async (sql) => {
    if (sql.includes('COUNT(*)')) return [[{ total: 1 }]];
    if (sql.includes('FROM lms_users')) return [[{ id: user.id, email: 'team@example.com', full_name: 'Team' }]];
    assert.match(sql, /AS lead_data, w\.data AS work_data/);
    return [[{ id: leadId, lead_data: { name: 'Test', email: 'person@example.com', mobile: '9876543210' },
      work_data: { assigned_to: user.id, status: 'Follow up', notes: 'Call tomorrow' } }]];
  } };
  const result = await counsellorSheet(db, { id: 'admin', role: 'admin' });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].lead.email, 'person@example.com');
  assert.equal(result.rows[0].work.status, 'Follow up');
  assert.equal(result.users[0].id, user.id);
});

test('bulk assignment only writes existing leads to a permitted counsellor', async () => {
  const writes = [];
  const connection = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      if (sql.includes("collection = 'inbound_leads'")) return [[{ id: leadId }]];
      if (sql.startsWith('SELECT')) return [[]];
      writes.push({ sql, params });
      return [[]];
    },
  };
  const db = { execute: async () => [[{ id: user.id }]], getConnection: async () => connection };
  const result = await counsellorSheet(db, { id: 'admin', role: 'admin' }, { action: 'assign_many', lead_ids: [leadId], assigned_to: user.id });
  assert.equal(result.assigned, 1);
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(writes[1].params[1]).assigned_to, user.id);
  await assert.rejects(counsellorSheet(db, user, { action: 'assign_many', lead_ids: [leadId], assigned_to: user.id }), { status: 403 });
});

test('ten remarks update the same lead and retain earlier notes with author and audit', async () => {
  const writes=[]; let committed=false;
  const connection={beginTransaction:async()=>{},commit:async()=>{committed=true;},rollback:async()=>{},release:()=>{},execute:async(sql,params)=>{
    if(sql.includes("collection = 'inbound_leads'")){assert.match(sql,/FOR UPDATE/);return [[{id:leadId}]];}
    if(sql.startsWith('SELECT'))return [[{data:JSON.stringify({assigned_to:user.id,notes:'Earlier call',remark_1:'First call'})}]];
    writes.push({sql,params});return [[]];
  }};
  const db={getConnection:async()=>connection};
  const result=await counsellorSheet(db,{...user,email:'counsellor@example.com'},{action:'update',lead_id:leadId,changes:{remark_10:'Last follow-up'}});
  assert.equal(result.work.remark_1,'First call');assert.equal(result.work.notes,'Earlier call');
  assert.equal(result.work.remark_10_by,'counsellor@example.com');assert.ok(result.work.remark_10_at);assert.ok(committed);
  assert.equal(writes[1].params[0],leadId);assert.match(writes[0].sql,/counsellor_work_audit/);
  assert.ok(writes.every(w=>!w.sql.includes("VALUES ('inbound_leads'")));
  await assert.rejects(()=>counsellorSheet(db,user,{action:'update',lead_id:leadId,changes:{remark_11:'No'}}),{status:400});
  await assert.rejects(()=>counsellorSheet(db,user,{action:'update',lead_id:leadId,changes:{remark_1:'x'.repeat(2001)}}),{status:400});
});
test('filters preserve counsellor ownership and allow due leads with default New status',async()=>{
  const queries=[]; const db={execute:async(sql,params)=>{queries.push({sql,params});return sql.includes('COUNT(*)')?[[{total:0}]]:[[]];}};
  await counsellorSheet(db,user,{assigned_to:'another-user',status:'New',due:'yes'});
  assert.deepEqual(queries[0].params,[user.id,'New']);
  assert.match(queries[0].sql,/COALESCE.*New.*NOT IN/);
});

test('both overview endpoints reject other roles and invalid filters before accessing student data', async () => {
  for (const action of ['overview', 'overview_leads']) {
    await assert.rejects(counsellorSheet({}, user, { action, assigned_to: user.id, metric: 'assigned' }), { status: 403 });
  }
  for (const [assigned_to, metric] of [['', 'contacted'], [user.id, 'constructor'], ['all', 'invalid'], [user.id, ['assigned']]]) {
    await assert.rejects(counsellorSheet({}, { role: 'admin' }, { action: 'overview_leads', assigned_to, metric }), { status: 400 });
  }
});

test('both team views require an inclusive pair of valid IST calendar dates through today', async () => {
  for (const action of ['overview', 'overview_leads']) {
    const input = { action, assigned_to: 'all', metric: 'contacted' };
    const day = '2024-02-29';
    for (const [from, to] of [
      [day, undefined], [undefined, day], ['', ''], [day, null], [[day], day],
      ['2024-02-30', day], ['2023-02-29', day], ['2024-2-01', day], [day, '2024-02-28'], [day, '9999-01-01'],
    ]) {
      await assert.rejects(counsellorSheet({}, { role: 'admin' }, { ...input, from, to }), { status: 400 });
    }
    await assert.rejects(counsellorSheet({}, user, { ...input, from: day, to: day }), { status: 403 });
  }
});

test('only the owner can log contact, stored in the audit with no transient work field', async () => {
  for (const status of [undefined, 'New', 'Follow up', 'Interested', 'Contacted', 'Enrolled', 'Not interested']) {
    const work = { assigned_to: user.id, status, remark_10: 'Existing note' };
    const writes = [];
    const connection = {
      beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
      execute: async (sql, params) => {
        if (sql.includes("collection = 'inbound_leads'")) return [[{ id: leadId }]];
        if (sql.startsWith('SELECT')) return [[{ data: work }]];
        writes.push({ sql, data: JSON.parse(params[1]) });
        return [[]];
      },
    };
    const db = { getConnection: async () => connection };
    const input = { action: 'update', lead_id: leadId, changes: { contact_logged: true } };
    for (const role of ['user', 'admin']) {
      await assert.rejects(counsellorSheet(db, { id: 'other', role }, input), { status: 403 });
    }
    for (const changes of [{ contact_logged: false }, { contact_logged: 'yes' }, { contact_logged: true, status: 'Enrolled' }]) {
      await assert.rejects(counsellorSheet(db, user, { ...input, changes }), { status: 400 });
    }
    assert.equal(writes.length, 0);
    const result = await counsellorSheet(db, user, input);
    const wasNew = !status || status === 'New';
    assert.equal(result.ok, true);
    assert.equal(result.work.status, wasNew ? 'Contacted' : status);
    assert.equal(result.work.remark_10, work.remark_10);
    assert.equal(result.work.contact_logged, undefined);
    assert.equal(writes.length, wasNew ? 2 : 1);
    assert.match(writes[0].sql, /counsellor_work_audit/);
    const record = writes[0].data;
    assert.equal(record.changes.contact_logged, true);
    assert.equal(record.by, user.id);
    assert.equal(record.lead_id, leadId);
    assert.ok(Number.isFinite(Date.parse(record.at)));
    if (wasNew) {
      assert.equal(record.changes.status, 'Contacted');
      assert.equal(record.before.status, status ?? null);
      assert.equal(writes[1].data.contact_logged, undefined);
    }
  }
});

test('the newest nonempty remark survives reassignment and legacy notes do not inherit the new owner or time', async () => {
  const at = '2026-12-22T12:00:00.000Z';
  const work = [
    { remark_10: 'First', remark_10_at: '2026-12-21T11:00:00Z', remark_1: 'Corrected', remark_1_by: 'Rita', remark_1_at: at,
      remark_2: '  ', remark_2_at: '2026-12-23T10:00:00Z' },
    { remark_9: 'Earlier', remark_9_at: at, remark_10: 'Later', remark_10_at: at },
    { notes: 'Original call', updated_by: 'admin', updated_at: at },
    {},
  ];
  const db = { execute: async sql => sql.startsWith('SELECT COUNT') ? [[{ total: 4 }]] : [work.map((data, i) => ({
    owner_id: user.id, lead_data: { extra_data: { private: true } }, work_data: i % 2 ? data : JSON.stringify(data),
  }))] };
  const { rows } = await counsellorSheet(db, { role: 'super_admin' }, { action: 'overview_leads', assigned_to: 'all', metric: 'assigned' });
  assert.deepEqual(rows.map(r => r.latest_remark), [
    { text: 'Corrected', by: 'Rita', at, number: 1 },
    { text: 'Later', by: null, at, number: 10 },
    { text: 'Original call', by: null, at: null, number: null },
    null,
  ]);
  assert.equal(rows[0].counsellor_id, user.id);
  assert.equal(rows[0].lead.extra_data, undefined);
  assert.equal(rows[0].work.remark_10, undefined);
});

// Exercise the actual aggregate and list predicates together with a tiny, in-memory relational fixture.
const sqlite = process.getBuiltinModule?.('node:sqlite');
function sheetFixture(t) {
  const store = new sqlite.DatabaseSync(':memory:');
  t.after(() => store.close());
  store.function('JSON_UNQUOTE', value => value == null ? null : String(value));
  store.function('DATE_FORMAT', (value, _format) => String(value).replace(' ', 'T') + 'Z');
  store.exec(`
    CREATE TABLE lms_users (id TEXT PRIMARY KEY, full_name TEXT, email TEXT, is_approved INTEGER);
    CREATE TABLE lms_records (collection TEXT, id TEXT, data TEXT, created_at INTEGER,
      record_user_id AS (json_extract(data, '$.user_id')), record_status AS (json_extract(data, '$.status')),
      record_email AS (json_extract(data, '$.email')), record_mobile AS (json_extract(data, '$.mobile')),
      PRIMARY KEY(collection, id));
  `);
  const db = { execute: async (sql, args) => [store.prepare(sql).all(...args)] };
  const [a, b, empty, disabled, other] = [1, 2, 3, 4, 5].map(n => String(n).repeat(36));
  const put = (collection, id, data, created = 0) => store.prepare('INSERT INTO lms_records VALUES (?,?,?,?)').run(collection, id, JSON.stringify(data), created);
  for (const id of [a, b, empty, disabled, other]) {
    store.prepare('INSERT INTO lms_users VALUES (?,?,?,?)').run(id, id, '', Number(id !== disabled));
    put('user_permissions', id, { user_id: id, permission: id === other ? 'lead-push' : 'crm.counsellor' });
  }
  put('user_permissions', 'duplicate', { user_id: a, permission: 'crm.counsellor' });
  return { store, db, a, b, empty, disabled, other, put };
}

test('counts match each lead list and team total, including zero assignments and reassignment', { skip: !sqlite }, async t => {
  const { store, db, a, b, empty, disabled, other, put } = sheetFixture(t);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const leads = [
    [a, undefined, today], [a, 'Contacted'], [a, 'Interested', '2000-01-01'], [a, 'Follow up'],
    [a, 'Follow up', '2099-01-01'], [a, 'Enrolled', today], [a, 'Not interested', today],
    [b, 'Interested'], [a, 'Interested', today, { deleted_at: today }], [a, 'New', today, { extra_data: { is_test_lead: true } }],
    [disabled, 'Contacted'], [other, 'Contacted'], [null, 'Interested'],
  ];
  leads.forEach(([assigned_to, status, next_follow_up, extra], index) => {
    put('inbound_leads', String(index), { name: index === 2 ? 'A_1' : 'A01', ...extra }, index);
    put('counsellor_work', String(index), { assigned_to, status, next_follow_up });
  });
  const query = input => counsellorSheet(db, { role: 'admin' }, input);
  const { counsellors, as_of } = await query({ action: 'overview' });
  assert.equal(as_of, today);
  assert.deepEqual(counsellors.map(c => [c.id, c.assigned, c.contacted, c.interested, c.pending]), [
    [a, 7, 6, 1, 3], [b, 1, 1, 1, 0], [empty, 0, 0, 0, 0],
  ]);
  for (const metric of ['assigned', 'contacted', 'interested', 'pending']) {
    const team = await query({ action: 'overview_leads', assigned_to: 'all', metric });
    assert.equal(team.total, counsellors.reduce((sum, c) => sum + c[metric], 0));
    for (const c of counsellors) {
      const { total, rows } = await query({ action: 'overview_leads', assigned_to: c.id, metric });
      assert.equal(total, c[metric]);
      assert.deepEqual(rows, team.rows.filter(r => r.counsellor_id === c.id));
      if (c.id === a && metric === 'pending') assert.deepEqual(rows.map(r => r.id), ['2', '0', '3']);
    }
  }
  const detail = { action: 'overview_leads', assigned_to: a, metric: 'assigned' };
  const page = await query({ ...detail, page: 1, size: 2 });
  assert.equal(page.total, 7);
  assert.deepEqual(page.rows.map(r => r.id), ['4', '3']);
  assert.equal((await query({ ...detail, search: 'a_1' })).total, 1);
  store.prepare("UPDATE lms_records SET data = json_set(data, '$.assigned_to', ?) WHERE collection = 'counsellor_work' AND id = '2'").run(b);
  assert.deepEqual((await query({ action: 'overview' })).counsellors.map(c => [c.assigned, c.interested]), [[6, 0], [2, 2], [0, 0]]);
});

function datedRecords(a, b) {
  const records = [];
  const start = '2024-02-28T18:30:00.000Z';
  const end = '2024-02-29T18:30:00.000Z';
  const day = '2024-02-29';
  const put = (collection, id, data, iso) => records.push([collection, id, data, iso.slice(0, 23).replace('T', ' ')]);
  const lead = (id, data, extra = {}, created = '2024-02-01T05:00:00.000Z') => {
    put('inbound_leads', id, { name: 'Student ' + id, ...extra }, '2024-01-01T05:00:00.000Z');
    put('counsellor_work', id, data, created);
  };
  const log = (lead_id, by, at, before, changes, inserted = at) => {
    put('counsellor_work_audit', String(records.length), { lead_id, by, at, before, changes }, inserted);
  };
  const assign = (id, at, oldId, newId) => log(id, 'admin', at, { assigned_to: oldId }, { assigned_to: newId });
  const change = (id, by, at, oldStatus, newStatus) => log(id, by, at, { status: oldStatus }, { status: newStatus });
  // Both counsellors worked on the same student. The student was subsequently
  // returned to A, enrolled and given a different follow-up date.
  lead('1', { assigned_to: a, status: 'Enrolled', next_follow_up: '2024-03-20', remark_10: 'Latest note' }, {}, start);
  assign('1', start, null, a);
  change('1', a, day + 'T03:00:00.000Z', 'New', 'Interested');
  log('1', a, day + 'T04:00:00.000Z', {}, { contact_logged: true });
  assign('1', day + 'T07:00:00.000Z', a, b);
  change('1', b, day + 'T07:30:00.000Z', 'Interested', 'Follow up');
  log('1', b, day + 'T08:00:00.000Z', { next_follow_up: null }, { next_follow_up: day });
  assign('1', end, b, a);
  change('1', a, '2024-03-01T00:00:00.000Z', 'Follow up', 'Contacted');
  change('1', a, '2024-03-02T00:00:00.000Z', 'Contacted', 'Enrolled');
  log('1', a, '2024-03-02T00:00:00.000Z', { next_follow_up: day }, { next_follow_up: '2024-03-20' });
  // Contact logged in the final millisecond. The insert timestamp was already the next IST day.
  lead('2', { assigned_to: a, status: 'Interested' });
  log('2', a, '2024-02-29T18:29:59.999Z', {}, { contact_logged: true }, end);
  assign('2', start, a, a);
  change('2', a, end, 'New', 'Interested');
  lead('3', { assigned_to: b, status: 'Follow up', next_follow_up: '2024-03-12' });
  log('3', b, end, { next_follow_up: null }, { next_follow_up: '2024-03-12' });
  lead('4', { assigned_to: b, status: 'Contacted', next_follow_up: day });
  log('4', b, end, { next_follow_up: null }, { next_follow_up: day });
  change('4', b, start, 'Contacted', 'Contacted');
  log('4', b, start, { remark_2: null }, { remark_2: 'Asked for details' });
  log('4', b, '2024-02-28T18:29:59.999Z', {}, { contact_logged: true }, start);
  lead('5', { assigned_to: b }, { connection_name: 'Counsellor entry', extra_data: { entered_by: a } }, day + 'T05:00:00.000Z');
  assign('5', end, a, b);
  lead('6', { assigned_to: b, status: 'Follow up' }, {}, end);
  lead('7', { assigned_to: a, next_follow_up: '2024-02-10' });
  lead('8', { assigned_to: b, next_follow_up: day, status: 'Not interested' });
  lead('9', { assigned_to: a, status: 'Interested', next_follow_up: day }, { deleted_at: end });
  lead('10', { assigned_to: a, status: 'Interested', next_follow_up: day }, { extra_data: { is_test_lead: true } });
  for (const id of ['9', '10']) {
    assign(id, start, null, a);
    change(id, a, start, 'New', 'Interested');
  }
  return records;
}

async function checkDatedOverview(db, a, b) {
  const day = '2024-02-29';
  const query = input => counsellorSheet(db, { role: 'admin' }, { from: day, to: day, ...input });
  const { counsellors, as_of } = await query({ action: 'overview' });
  assert.equal(as_of, day);
  assert.deepEqual(counsellors.slice(0, 2).map(c => [c.id, c.assigned, c.contacted, c.interested, c.pending]), [
    [a, 2, 2, 1, 1], [b, 1, 1, 0, 2],
  ]);
  const lists = {};
  for (const metric of ['assigned', 'contacted', 'interested', 'pending']) {
    const team = await query({ action: 'overview_leads', assigned_to: 'all', metric });
    assert.equal(team.total, counsellors.reduce((sum, c) => sum + c[metric], 0));
    assert.equal(team.as_of, day);
    lists[metric] = team.rows;
    for (const c of counsellors) {
      const { total, rows } = await query({ action: 'overview_leads', assigned_to: c.id, metric });
      assert.equal(total, c[metric]);
      assert.deepEqual(rows, team.rows.filter(r => r.counsellor_id === c.id));
    }
  }
  assert.deepEqual(lists.assigned.map(row => [row.id, row.counsellor_id]), [['1', b], ['5', a], ['1', a]]);
  assert.equal(lists.assigned[1].activity_at, day + 'T05:00:00.000Z');
  assert.deepEqual(lists.contacted.map(row => row.activity_at), [day + 'T18:29:59.999Z', day + 'T07:30:00.000Z', day + 'T04:00:00.000Z']);
  assert.equal(lists.interested[0].activity_at, day + 'T03:00:00.000Z');
  assert.equal(lists.interested[0].work.status, 'Enrolled');
  assert.deepEqual(lists.pending.map(row => row.id), ['7', '1', '3']);
  assert.ok(lists.pending.every(row => row.activity_at === null));
  assert.deepEqual(lists.pending[1].work, { status: 'Follow up', next_follow_up: day });
  assert.equal(lists.pending[1].latest_remark.text, 'Latest note');
  assert.equal(lists.pending[2].work.next_follow_up, null);
  const params = { action: 'overview_leads', assigned_to: 'all', metric: 'assigned', search: 'student 1', size: 1 };
  const page = await query({ ...params, page: 1 });
  assert.equal(page.total, 2);
  assert.deepEqual(page.rows, [lists.assigned[2]]);
  assert.deepEqual(await query({ ...params, page: 2 }), { total: 2, rows: [], as_of: day });
  assert.deepEqual(await query({ ...params, search: '%' }), { total: 0, rows: [], as_of: day });
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const range = { from: '2024-02-28', to: today };
  const throughToday = await query({ action: 'overview', ...range });
  const pending = await query({ action: 'overview_leads', ...range, assigned_to: 'all', metric: 'pending' });
  assert.equal(pending.total, 4);
  assert.equal(throughToday.counsellors.reduce((sum, c) => sum + c.pending, 0), pending.total);
}

test('dated team counts and drilldowns use distinct audited activity, IST boundaries and end-of-day ownership', { skip: !sqlite }, async t => {
  const { db, a, b, put } = sheetFixture(t);
  for (const row of datedRecords(a, b)) put(...row);
  await checkDatedOverview(db, a, b);
});
