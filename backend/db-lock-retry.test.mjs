import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryDatabaseLock } from './db-lock-retry.mjs';
import { sealQueue, enqueueLeads, finishItem } from './queue.mjs';

for (const code of ['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT']) test(`retries ${code} with a bounded delay`, async () => {
 let calls=0;const delays=[];
 assert.equal(await retryDatabaseLock(async()=>{if(++calls<3)throw Object.assign(new Error('lock'),{code});return 'saved';},{wait:async ms=>delays.push(ms)}),'saved');
 assert.equal(calls,3);assert.equal(delays.length,2);assert.ok(delays.every(ms=>ms>=50&&ms<1100));
});
test('does not retry ambiguous network errors or validation failures',async()=>{
 for(const code of ['ECONNRESET','ER_DUP_ENTRY','VALIDATION']){let calls=0;await assert.rejects(retryDatabaseLock(async()=>{calls++;throw Object.assign(new Error(code),{code});}));assert.equal(calls,1);}
});
test('persistent deadlocks stop after five attempts',async()=>{
 let calls=0;await assert.rejects(retryDatabaseLock(async()=>{calls++;throw Object.assign(new Error('lock'),{errno:1213});},{wait:async()=>{}}));assert.equal(calls,5);
});
test('schedule sealing rolls back and releases before retry, preserving intended date',async()=>{
 const events=[];let attempt=0;const date='2099-01-01T06:00:00.000Z';
 const db={getConnection:async()=>{const n=++attempt;return {
 beginTransaction:async()=>events.push(`begin${n}`),commit:async()=>events.push(`commit${n}`),rollback:async()=>events.push(`rollback${n}`),release:()=>events.push(`release${n}`),
 execute:async sql=>{if(sql.startsWith('SELECT data'))return [[{data:{status:'uploading',total_leads:2,scheduled_at:date}}]];if(sql.includes('COUNT'))return [[{count:2}]];if(n===1)throw Object.assign(new Error('lock'),{code:'ER_LOCK_DEADLOCK'});return [{}];}
 };}};
 const result=await sealQueue(db,'batch');assert.equal(result.status,'scheduled');assert.equal(result.scheduled_at,date);
 assert.deepEqual(events,['begin1','rollback1','release1','begin2','commit2','release2']);
});
test('queue chunk deadlock retry keeps identical sorted task identities',async()=>{
 const writes=[];const db={execute:async()=>[[{data:{status:'uploading',total_leads:2,university_id:'uni'}}]],query:async(sql,args)=>{writes.push(structuredClone(args));if(writes.length===1)throw Object.assign(new Error('lock'),{errno:1213});return [{}];}};
 await enqueueLeads(db,'batch',[{index:1,leadData:{name:'A'}},{index:0,leadData:{name:'B'}}]);
 assert.deepEqual(writes[0],writes[1]);assert.deepEqual(writes[0][0].map(v=>v[1]),[0,1]);
});
test('delivery finalization locks batch before queue and retries without delivering again',async()=>{
 let attempt=0;const orders=[];
 const db={getConnection:async()=>{const n=++attempt;const order=[];orders.push(order);return {
 beginTransaction:async()=>{},rollback:async()=>{},release:()=>{},commit:async()=>{},
 execute:async(sql)=>{order.push(sql);if(sql.startsWith('SELECT data'))return [[{data:{status:'processing'}}]];if(sql.includes('COUNT'))return [[{count:0}]];if(n===1&&sql.startsWith('UPDATE lms_records'))throw Object.assign(new Error('lock'),{errno:1213});return [{}];}
 };}};
 await finishItem(db,{batch_id:'batch',lead_index:0},null,{status:'Success'});
 assert.equal(attempt,2);for(const order of orders){assert.match(order[0],/SELECT data.*FOR UPDATE/);assert.match(order[1],/^UPDATE lms_lead_queue/);}
});
