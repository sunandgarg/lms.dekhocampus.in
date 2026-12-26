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
  assert.match(queries[1].sql, /ORDER BY received_at DESC,id DESC/);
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
      record_batch_id AS (json_extract(data, '$.batch_id')), record_university_id AS (json_extract(data, '$.university_id')),
      PRIMARY KEY(collection, id));
  `);
  const db = { execute: async (sql, args = []) => [store.prepare(sql).all(...args)] };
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

test('current workload is admin-only and rejects invalid drilldown filters before querying', async () => {
  for (const action of ['workload', 'workload_leads']) {
    await assert.rejects(counsellorSheet({}, user, { action }), { status: 403 });
  }
  for (const [assigned_to, metric] of [
    [undefined, 'new'], ['', 'new'], ['unassigned', 'new'], [[user.id], 'new'],
    ['all', 'pending'], ['all', 'constructor'], ['all', ['new']], ['all', undefined],
  ]) {
    await assert.rejects(counsellorSheet({}, { role: 'admin' }, { action: 'workload_leads', assigned_to, metric }), { status: 400 });
  }
});

test('current workload counters and lead lists agree on owners, open dates, exclusions and ordering', { skip: !sqlite }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-20T18:30:00.000Z') });
  const { db, a, b, empty, disabled, other, put } = sheetFixture(t);
  const today = '2026-11-21';
  const records = [
    ['new-none', a, undefined, undefined, 1, 1], ['new-today', a, 'New', today, 2, 2],
    ['overdue-recent', a, 'Contacted', '2026-11-20', 3, 3], ['overdue-old', a, 'Interested', '2026-11-19', 4, 4],
    ['today', a, 'Contacted', today, 5, 5], ['tomorrow', a, 'Follow up', '2026-11-22', 6, 6],
    ['day-seven', a, 'Follow up', '2026-11-28', 7, 7], ['day-eight', a, 'Follow up', '2026-11-29', 8, 8],
    ['undated-first', a, 'Follow up', undefined, 90, 10], ['undated-second', a, 'Follow up', '', 80, 20],
    ['undated-third', a, 'Follow up', null, 70, 30], ['enrolled', a, 'Enrolled', '2026-11-19', 9, 9],
    ['not-interested', a, 'Not interested', today, 10, 10],
    ['b-new', b, 'New', '2026-11-28', 11, 11], ['b-undated', b, 'Follow up', undefined, 12, 40],
    ['deleted', a, 'New', today, 13, 13, { deleted_at: today }],
    ...[true, 1, 'true', '1'].map((is_test_lead, index) => [`test-${index}`, a, 'New', today, 14, 14, { extra_data: { is_test_lead } }]),
    ['disabled', disabled, 'New', today, 15, 15], ['other-role', other, 'New', today, 16, 16],
    ['unassigned', null, 'New', today, 17, 17],
  ];
  for (const [id, assigned_to, status, next_follow_up, received, created, extra] of records) {
    put('inbound_leads', id, { name: id === 'new-none' ? 'Case_%!' : id, email: `${id}@example.com`,
      mobile: id === 'b-new' ? '9876543210' : '', city: 'Delhi', course: 'MBA', private: 'hidden', ...extra }, received);
    put('counsellor_work', id, { assigned_to, status, next_follow_up,
      remark_10: 'Latest call', remark_10_by: 'counsellor@example.com', remark_10_at: '2026-11-20T12:00:00.000Z' }, created);
  }
  put('inbound_leads', 'never-assigned', { name: 'No work record' });
  put('counsellor_work', 'missing-lead', { assigned_to: a, status: 'New' });
  const query = input => counsellorSheet(db, { role: 'super_admin' }, input);
  const summary = await query({ action: 'workload', from: '2024-01-01', to: '2024-01-01' });
  assert.equal(summary.today, today);
  assert.equal(summary.as_of, today);
  assert.deepEqual(summary.counsellors.map(c => [c.id, c.assigned, c.new, c.overdue, c.today, c.upcoming, c.undated]), [
    [a, 13, 2, 2, 2, 2, 3], [b, 2, 1, 0, 0, 1, 1], [empty, 0, 0, 0, 0, 0, 0],
  ]);
  const lists = {};
  for (const metric of ['assigned', 'new', 'overdue', 'today', 'upcoming', 'undated']) {
    const all = await query({ action: 'workload_leads', assigned_to: 'all', metric });
    assert.equal(all.as_of, today);
    assert.equal(all.today, today);
    assert.equal(all.total, summary.counsellors.reduce((sum, c) => sum + c[metric], 0));
    assert.equal(all.rows.length, all.total);
    lists[metric] = all.rows;
    for (const person of summary.counsellors) {
      const detail = await query({ action: 'workload_leads', assigned_to: person.id, metric });
      assert.equal(detail.total, person[metric]);
      assert.deepEqual(detail.rows, all.rows.filter(row => row.counsellor_id === person.id));
    }
  }
  assert.deepEqual(lists.new.map(row => row.id), ['b-new', 'new-today', 'new-none']);
  assert.deepEqual(lists.overdue.map(row => row.id), ['overdue-old', 'overdue-recent']);
  assert.deepEqual(lists.today.map(row => row.id), ['today', 'new-today']);
  assert.deepEqual(lists.upcoming.map(row => row.id), ['tomorrow', 'b-new', 'day-seven']);
  assert.deepEqual(lists.undated.map(row => row.id), ['undated-first', 'undated-second', 'undated-third', 'b-undated']);
  assert.deepEqual(Object.keys(lists.new[0].lead), ['name', 'email', 'mobile', 'city', 'course']);
  assert.deepEqual(lists.new[0].latest_remark, { text: 'Latest call', number: 10, by: 'counsellor@example.com', at: '2026-11-20T12:00:00.000Z' });
  const detail = { action: 'workload_leads', assigned_to: 'all', metric: 'new' };
  assert.deepEqual((await query({ ...detail, page: 1, size: 1 })).rows, [lists.new[1]]);
  assert.deepEqual((await query({ ...detail, page: 3, size: 1 })).rows, []);
  assert.deepEqual((await query({ ...detail, search: 'case_%!' })).rows.map(row => row.id), ['new-none']);
  assert.equal((await query({ ...detail, search: '%' })).total, 1);
  assert.equal((await query({ ...detail, search: '987654' })).total, 1);
  assert.equal((await query({ ...detail, search: 'B-NEW@EXAMPLE.COM' })).total, 1);
});

test('current workload rolls follow-ups across the IST midnight boundary', { skip: !sqlite }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-20T18:29:59.999Z') });
  const { db, a, put } = sheetFixture(t);
  put('inbound_leads', leadId, { name: 'Student' });
  put('counsellor_work', leadId, { assigned_to: a, status: 'Follow up', next_follow_up: '2026-11-20' });
  const query = () => counsellorSheet(db, { role: 'admin' }, { action: 'workload' });
  const before = await query();
  assert.equal(before.today, '2026-11-20');
  assert.equal(before.counsellors[0].today, 1);
  assert.equal(before.counsellors[0].overdue, 0);
  t.mock.timers.tick(1);
  const after = await query();
  assert.equal(after.today, '2026-11-21');
  assert.equal(after.counsellors[0].today, 0);
  assert.equal(after.counsellors[0].overdue, 1);
});

test('workload drilldowns bound page size and offset', async () => {
  const queries = [];
  const db = { execute: async sql => { queries.push(sql); return sql.startsWith('SELECT COUNT') ? [[{ total: 0 }]] : [[]]; } };
  const query = input => counsellorSheet(db, { role: 'admin' }, { action: 'workload_leads', assigned_to: 'all', metric: 'assigned', ...input });
  await query({ size: 1000, page: 100001 });
  assert.match(queries.at(-1), /LIMIT 100 OFFSET 10000000$/);
  await query({ size: -1, page: -1 });
  assert.match(queries.at(-1), /LIMIT 1 OFFSET 0$/);
  await query({ size: 'invalid', page: 'invalid' });
  assert.match(queries.at(-1), /LIMIT 25 OFFSET 0$/);
});

test('lead sheet deep links validate the lead ID and retain counsellor ownership', { skip: !sqlite }, async t => {
  const { db, a, b, put } = sheetFixture(t);
  put('inbound_leads', leadId, { name: 'Assigned elsewhere' });
  put('counsellor_work', leadId, { assigned_to: b });
  const mine = { id: a, role: 'user' };
  const hidden = await counsellorSheet(db, mine, { lead_id: leadId, assigned_to: b });
  assert.equal(hidden.total, 0);
  assert.deepEqual(hidden.rows, []);
  assert.equal((await counsellorSheet(db, { id: b, role: 'user' }, { lead_id: leadId })).total, 1);
  assert.equal((await counsellorSheet(db, { role: 'admin' }, { lead_id: leadId })).rows[0].id, leadId);
  for (const lead_id of ['', null, [], 'invalid']) {
    await assert.rejects(counsellorSheet({}, mine, { lead_id }), { status: 400 });
  }
});

test('bulk reassignment moves the current workload and preserves all ten remarks', { skip: !sqlite }, async t => {
  const { store, db, a, b, put } = sheetFixture(t);
  const remarks = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`remark_${i + 1}`, `Call ${i + 1}`]));
  put('inbound_leads', leadId, { name: 'Student' });
  put('counsellor_work', leadId, { assigned_to: a, status: 'Follow up', next_follow_up: '2000-01-01', notes: 'Earlier note', ...remarks });
  db.getConnection = async () => ({
    beginTransaction: async () => store.exec('BEGIN'), commit: async () => store.exec('COMMIT'),
    rollback: async () => store.exec('ROLLBACK'), release: () => {},
    execute: async (sql, params) => {
      const portable = sql.replace(/ FOR UPDATE$/, '').replace(
        'ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, VALUES(data))',
        'ON CONFLICT(collection,id) DO UPDATE SET data = json_patch(lms_records.data, excluded.data)');
      return [store.prepare(portable).all(...params)];
    },
  });
  const admin = { id: 'admin', role: 'admin', email: 'admin@example.com' };
  const before = await counsellorSheet(db, admin, { action: 'workload' });
  assert.deepEqual(before.counsellors.slice(0, 2).map(c => [c.assigned, c.overdue]), [[1, 1], [0, 0]]);
  const targets=[{lead_id:leadId,university_id:'2'.repeat(36),university:'Amity Noida',reason:'Invalid email',status:'Fail',retry_at:new Date().toISOString()}];
  await counsellorSheet(db, admin, { action: 'assign_many', lead_ids: [leadId], assigned_to: b, request_alternate_details: true, failure_targets:targets });
  const after = await counsellorSheet(db, admin, { action: 'workload' });
  assert.deepEqual(after.counsellors.slice(0, 2).map(c => [c.assigned, c.overdue]), [[0, 0], [1, 1]]);
  const saved = JSON.parse(store.prepare("SELECT data FROM lms_records WHERE collection = 'counsellor_work' AND id = ?").get(leadId).data);
  for (const [key, value] of Object.entries(remarks)) assert.equal(saved[key], value);
  assert.equal(saved.notes, 'Earlier note');
  assert.deepEqual(JSON.parse(saved.follow_up_targets),targets);
  assert.match(saved.follow_up_request, /alternate contact/);
  assert.equal(saved.follow_up_requested_by, 'admin@example.com');
  assert.ok(Number.isFinite(Date.parse(saved.follow_up_requested_at)));
  assert.equal(saved.status, 'Follow up');
  assert.equal(saved.next_follow_up, '2000-01-01');
  const audit = JSON.parse(store.prepare("SELECT data FROM lms_records WHERE collection = 'counsellor_work_audit'").get().data);
  assert.equal(audit.before.assigned_to, a);
  assert.equal(audit.changes.assigned_to, b);
  assert.equal(audit.changes.follow_up_request, saved.follow_up_request);
  const alternate={alternate_name:'Confirmed student',alternate_email:'confirmed@example.org',alternate_mobile:'9876543211'};
  await counsellorSheet(db,{id:b,role:'user',email:'second@example.org'},{action:'update',lead_id:leadId,changes:alternate});
  const refreshed=await counsellorSheet(db,{id:b,role:'user'},{lead_id:leadId});
  assert.equal(refreshed.rows.length,1);
  for(const [key,value] of Object.entries({...remarks,...alternate}))assert.equal(refreshed.rows[0].work[key],value);
  const oldOwner=await counsellorSheet(db,{id:a,role:'user'},{lead_id:leadId});
  assert.equal(oldOwner.rows.length,0);
  const batchId='9'.repeat(36),attemptId='8'.repeat(36);
  const timestamp=new Date(Date.now()+1000).toISOString().slice(0,23).replace('T',' ');
  store.prepare("UPDATE lms_records SET data=json_set(data,'$.batch_ids',json(?)) WHERE collection='inbound_leads' AND id=?").run(JSON.stringify([batchId]),leadId);
  put('upload_batches',batchId,{user_id:b,university_id:targets[0].university_id,contact_variant:'alternate'},timestamp);
  put('leads',attemptId,{batch_id:batchId,status:'Fail',extra_data:{inbound_lead_id:leadId},api_response:'Invalid mobile'},timestamp);
  const historyBefore=store.prepare("SELECT data FROM lms_records WHERE collection IN ('leads','upload_batches','inbound_leads') ORDER BY collection,id").all();
  const beforeReassign=refreshed.rows[0].work;
  await counsellorSheet(db,admin,{action:'reassign_followups',assigned_from:b,assigned_to:a,followups:[{lead_id:leadId,university_id:targets[0].university_id}]});
  const moved=await counsellorSheet(db,{id:a,role:'user'},{lead_id:leadId});
  assert.equal(moved.rows.length,1);
  for(const key of Object.keys(beforeReassign).filter(key=>!['assigned_to','updated_at','updated_by'].includes(key)))assert.equal(moved.rows[0].work[key],beforeReassign[key]);
  assert.deepEqual(store.prepare("SELECT data FROM lms_records WHERE collection IN ('leads','upload_batches','inbound_leads') ORDER BY collection,id").all(),historyBefore);
  assert.equal((await counsellorSheet(db,{id:b,role:'user'},{lead_id:leadId})).rows.length,0);
  await assert.rejects(counsellorSheet(db,admin,{action:'reassign_followups',assigned_from:b,assigned_to:a,followups:[{lead_id:leadId,university_id:targets[0].university_id}]}),{status:409});
  await assert.rejects(counsellorSheet(db,{id:b,role:'user'},{action:'reassign_followups',assigned_from:a,assigned_to:b,followups:[{lead_id:leadId,university_id:targets[0].university_id}]}),{status:403});
});


test('sheet deduplicates matching email and mobile before paging without crossing ownership', { skip: !sqlite }, async t => {
  const { db, a, b, put } = sheetFixture(t);
  const contacts = [['same@example.org','9876543210',a],['SAME@example.org','9876543210',a],['same@example.org','9876543211',a],['different@example.org','9876543210',a],['','',a],['','',a],['same@example.org','9876543210',b]];
  contacts.forEach(([email,mobile,assigned_to],i) => {
    put('inbound_leads',String(i),{name:'Student',email,mobile,state:'Delhi',city:'New Delhi'},i);
    put('counsellor_work',String(i),{assigned_to,remark_1:'Saved note'});
  });
  const result = await counsellorSheet(db,{id:a,role:'user'},{});
  assert.equal(result.total,5);
  assert.equal(result.rows.length,5);
  assert.ok(result.rows.some(row=>row.id==='1'));
  assert.ok(!result.rows.some(row=>row.id==='0'||row.id==='6'));
  assert.equal(result.rows[0].lead.state,'Delhi');
  assert.equal(result.rows[0].work.remark_1,'Saved note');
});

test('both lead tabs filter before pagination and retain counsellor ownership', async () => {
  for (const bucket of ['recovery','bulk']) {
    const db={execute:async(sql,params)=>{
      assert.match(sql,/assignment_bucket/);
      assert.match(sql,/follow_up_request/);
      assert.match(sql,/assigned_to/);
      assert.deepEqual(params,[user.id,bucket]);
      return sql.includes('COUNT(*)')?[[{total:0}]]:[[]];
    }};
    assert.equal((await counsellorSheet(db,user,{bucket})).total,0);
  }
  await assert.rejects(counsellorSheet({},user,{bucket:'invalid'}),{status:400});
});

test('admin chooses destination tab explicitly, retaining lead history fields', async () => {
  for(const bucket of ['recovery','bulk']) {
    let saved;
    const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},execute:async(sql,params)=>{
      if(sql.includes("collection = 'inbound_leads'"))return [[{id:leadId}]];
      if(sql.startsWith('SELECT'))return [[{data:{remark_1:'Saved earlier',alternate_email:'student@example.com',assignment_bucket:'bulk'}}]];
      if(sql.includes("VALUES ('counsellor_work'"))saved=JSON.parse(params[1]);
      return [[]];
    }};
    const db={execute:async()=>[[{id:user.id}]],getConnection:async()=>connection};
    await counsellorSheet(db,{id:'admin',role:'admin'},{action:'assign_many',lead_ids:[leadId],assigned_to:user.id,assignment_bucket:bucket});
    assert.equal(saved.assignment_bucket,bucket);assert.equal(saved.assigned_to,user.id);
    assert.equal('remark_1' in saved,false);assert.equal('alternate_email' in saved,false);
  }
  await assert.rejects(counsellorSheet({}, {role:'admin'}, {action:'assign_many',assignment_bucket:'invalid'}),{status:400});
  await assert.rejects(counsellorSheet({}, user, {action:'assign_many',assignment_bucket:'recovery'}),{status:403});
});
