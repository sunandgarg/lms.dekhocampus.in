import test from 'node:test';
import assert from 'node:assert/strict';
import { whereClause, executeRecords } from './records.mjs';

test('record filters use bound values', () => {
  const params = [];
  const sql = whereClause({ table: 'leads', filters: [{ field: 'email', op: 'eq', value: "x' OR 1=1 --" }] }, params);
  assert.equal(params[0], 'leads');
  assert.equal(params[1], "x' OR 1=1 --");
  assert.doesNotMatch(sql, /OR 1=1/);
  assert.match(sql, /record_email/);
});

test('numeric filters compare numbers rather than strings', () => {
  const params = [];
  const sql = whereClause({ table: 'crm_contacts', filters: [{ field: 'lead_score', op: 'gt', value: 80 }] }, params);
  assert.match(sql, /CAST\(JSON_UNQUOTE/);
  assert.equal(params.at(-1), 80);
});

test('unknown fields and collections are rejected', () => {
  assert.throws(() => whereClause({ table: 'leads; DROP TABLE', filters: [] }, []), /Unknown collection/);
  assert.throws(() => whereClause({ table: 'leads', filters: [{ field: 'bad_field', op: 'eq', value: 1 }] }, []), /Unknown leads field/);
});

test('unfiltered delete is rejected before database access', async () => {
  const db = { execute: () => { throw new Error('database must not be called'); } };
  await assert.rejects(executeRecords(db, { table: 'crm_contacts', action: 'delete' }), /requires a filter/);
});

test('lead history cannot be deleted', async () => {
  await assert.rejects(executeRecords({}, { table: 'leads', action: 'delete', filters: [{ field: 'id', op: 'eq', value: 'x' }] }), /retained/);
});

test('selection returns only requested fields', async () => {
  const db = { execute: async () => [[{ data: { id: '1', name: 'Alice', mobile: '9999999999' } }]] };
  const result = await executeRecords(db, { table: 'leads', select: 'id, name', limit: 1 });
  assert.deepEqual(result.data, [{ id: '1', name: 'Alice' }]);
});

test('history date filters scheduled day before completion day using bound UTC boundaries', () => {
  const params = [];
  const sql = whereClause({table:'upload_batches', filters:[
    {field:'history_date',op:'gte',value:'2026-12-20 18:30:00.000'},
    {field:'history_date',op:'lte',value:'2026-12-21 18:29:59.999'}
  ]},params);
  assert.match(sql, /record_history_at >= \?/);
  assert.match(sql, /record_history_at <= \?/);
  assert.deepEqual(params,['upload_batches','2026-12-20 18:30:00.000','2026-12-21 18:29:59.999']);
  assert.throws(()=>whereClause({table:'leads',filters:[{field:'history_date',op:'gte',value:'x'}]},[]),/Unknown leads field/);
});

test('history window matches upload OR scheduled dates with paired boundaries', () => {
  const params=[];
  const window=['2026-12-18 18:30:00.000','2026-12-19 18:29:59.999'];
  const sql=whereClause({table:'upload_batches',filters:[{field:'history_window',op:'in',value:window}]},params);
  assert.match(sql,/UNION/);
  assert.match(sql,/FORCE INDEX \(records_created\)/);
  assert.match(sql,/FORCE INDEX \(records_history\)/);
  assert.deepEqual(params,['upload_batches',...window,...window]);
  assert.throws(()=>whereClause({table:'upload_batches',filters:[{field:'history_window',op:'in',value:['bad',null]}]},[]),/Invalid history/);
});


test('an unbounded history window does not materialize all history IDs',()=>{
 const params=[];
 const sql=whereClause({table:'upload_batches',filters:[{field:'history_window',op:'in',value:[null,null]}]},params);
 assert.doesNotMatch(sql,/UNION/);assert.deepEqual(params,['upload_batches']);
});

test('a batch insert in a caller transaction propagates deadlock for full rollback', async () => {
  let calls=0;
  const connection={execute:async()=>{calls++;throw Object.assign(new Error('deadlock'),{code:'ER_LOCK_DEADLOCK'});}};
  await assert.rejects(executeRecords(connection,{table:'upload_batches',action:'insert',values:{file_name:'transaction-check',total_leads:1,status:'uploading'}}),/deadlock/);
  assert.equal(calls,1);
});
test('an autocommit batch insert retries a rolled-back deadlock with the same ID', async () => {
  const ids=[];
  const pool={getConnection:async()=>{},execute:async(sql,params)=>{ids.push(params[1]);if(ids.length===1)throw Object.assign(new Error('deadlock'),{code:'ER_LOCK_DEADLOCK'});return [{}];}};
  await executeRecords(pool,{table:'upload_batches',action:'insert',values:{file_name:'transaction-check',total_leads:1,status:'uploading'}});
  assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
});
