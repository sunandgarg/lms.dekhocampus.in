import test from 'node:test';
import assert from 'node:assert/strict';
import {runProntoBulk} from './pronto-bulk.mjs';
const university_ids=['1'.repeat(36)];
test('dynamic rows queue once, isolate invalid students and retain existing review checks',async()=>{
 const calls=[];
 const rows=[{name:'One',email:'a@example.org',mobile:'9876543210'},{name:'Again',email:'A@example.org',mobile:'+91 9876543210'},{name:'Bad',email:'bad',mobile:'1'},{name:'Review',email:'r@example.org',mobile:'9876543211'}];
 const result=await runProntoBulk({rows,university_ids},async row=>{calls.push(row);if(row.email==='bad')throw Object.assign(new Error('Invalid email'),{status:400});return {queued:row.name==='Review'?0:1,review_required:row.name==='Review'};});
 assert.equal(calls.length,3);assert.equal(result.rows.length,4);assert.match(result.rows[1].error,/Repeated/);assert.match(result.rows[2].error,/Invalid email/);assert.equal(result.rows[3].result.review_required,true);assert.ok(calls.every(row=>row.action==='send'&&row.confirm_failed===undefined));
});
test('limits validate before any submission and all 20 rows are processed',async()=>{
 let calls=0;const send=async()=>{calls++;return {queued:1};};
 await assert.rejects(runProntoBulk({rows:Array(101).fill({}),university_ids},send),{status:400});assert.equal(calls,0);
 await assert.rejects(runProntoBulk({rows:[{}],university_ids:[]},send),{status:400});assert.equal(calls,0);
 const rows=Array.from({length:20},(_,i)=>({name:'Student '+i,email:`s${i}@example.org`,mobile:'9876543210'}));
 assert.equal((await runProntoBulk({rows,university_ids},send)).rows.length,20);assert.equal(calls,20);
});
