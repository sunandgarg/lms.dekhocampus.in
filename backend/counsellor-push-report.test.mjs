import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {counsellorPushReport,pushReportRange} from './counsellor-push-report.mjs';
const admin={role:'admin'},owner='1'.repeat(36),other='2'.repeat(36);
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.function('JSON_UNQUOTE',v=>v);
 sql.exec(`CREATE TABLE lms_users(id TEXT,full_name TEXT,email TEXT);CREATE TABLE lms_records(collection TEXT,id TEXT,data TEXT,created_at TEXT,
 record_user_id AS(json_extract(data,'$.user_id')),record_batch_id AS(json_extract(data,'$.batch_id')),record_university_id AS(json_extract(data,'$.university_id')),record_email AS(json_extract(data,'$.email')),record_mobile AS(json_extract(data,'$.mobile')),record_status AS(json_extract(data,'$.status')));`);
 const put=(c,id,data,at='2024-02-29 05:00:00.000')=>sql.prepare('INSERT INTO lms_records(collection,id,data,created_at) VALUES (?,?,?,?)').run(c,id,JSON.stringify(data),at);
 for(const id of [owner,other]){sql.prepare('INSERT INTO lms_users VALUES (?,?,?)').run(id,id===owner?'First':'Second','staff@example.org');put('user_permissions',id,{user_id:id,permission:'crm.counsellor'});}
 put('universities','u',{name:'Amity Noida'});
 function delivery(id,status,variant='primary',at,actor=owner){put('upload_batches',id,{user_id:actor,university_id:'u',contact_variant:variant},at);put('leads',id+'a',{batch_id:id,status,email:id+'@example.org',mobile:'0000000000',api_response:'Partner result'},at);}
 const db={execute:async(query,params)=>[sql.prepare(query).all(...params)]};return {db,put,delivery,sql};
}
test('counts and drilldowns agree, attribute by sender and retain zero-count counsellors',async()=>{
 const f=fixture();f.delivery('one','Success');f.delivery('two','Fail');f.delivery('three','Duplicate');f.delivery('four','Success','alternate');
 // A transport retry in the same batch must not inflate pushed count.
 f.put('leads','old',{batch_id:'four',status:'Rate_Limited',email:'four@example.org',mobile:'0000000000'},'2024-02-29 04:00:00.000');
 f.delivery('outside','Success','primary','2024-02-28 18:29:59.999');
 const input={from:'2024-02-29',to:'2024-02-29'};
 const result=await counsellorPushReport(f.db,admin,{...input,action:'push_overview'});const first=result.counsellors.find(r=>r.id===owner);
 assert.deepEqual([first.pushed,first.success,first.failed,first.duplicate,first.alternate_primary],[4,2,1,1,1]);
 assert.equal(result.counsellors.find(r=>r.id===other).pushed,0);
 for(const metric of ['pushed','success','failed','duplicate','alternate_primary']){const details=await counsellorPushReport(f.db,admin,{...input,action:'push_leads',owner,metric});assert.equal(details.total,first[metric]);assert.equal(details.rows.length,first[metric]);assert.ok(details.rows.every(r=>r.university==='Amity Noida'));}
 f.sql.close();
});
test('IST boundaries, invalid dates and admin-only authorization',async()=>{
 assert.deepEqual(pushReportRange({from:'2024-02-29',to:'2024-02-29'},new Date('2024-03-01')),{from:'2024-02-29',to:'2024-02-29',start:'2024-02-28 18:30:00.000',end:'2024-02-29 18:30:00.000'});
 assert.throws(()=>pushReportRange({from:'2024-02-30',to:'2024-03-01'}),{status:400});
 await assert.rejects(counsellorPushReport({}, {role:'user'},{action:'push_overview'}),{status:403});
 await assert.rejects(counsellorPushReport({},admin,{action:'push_leads',owner,metric:'constructor'}),{status:400});
});
