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
