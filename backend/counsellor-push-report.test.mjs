import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {counsellorPushReport,pushReportRange,counsellorPushCsv} from './counsellor-push-report.mjs';
const admin={role:'admin'},owner='1'.repeat(36),other='2'.repeat(36);
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.function('JSON_UNQUOTE',v=>v);
 sql.exec(`CREATE TABLE lms_users(id TEXT,full_name TEXT,email TEXT);CREATE TABLE lms_records(collection TEXT,id TEXT,data TEXT,created_at TEXT,
 record_user_id AS(json_extract(data,'$.user_id')),record_batch_id AS(json_extract(data,'$.batch_id')),record_university_id AS(json_extract(data,'$.university_id')),record_email AS(json_extract(data,'$.email')),record_mobile AS(json_extract(data,'$.mobile')),record_status AS(json_extract(data,'$.status')));`);
 const put=(c,id,data,at='2024-02-29 05:00:00.000')=>sql.prepare('INSERT INTO lms_records(collection,id,data,created_at) VALUES (?,?,?,?)').run(c,id,JSON.stringify(data),at);
 for(const id of [owner,other]){sql.prepare('INSERT INTO lms_users VALUES (?,?,?)').run(id,id===owner?'First':'Second','staff@example.org');put('user_permissions',id,{user_id:id,permission:'crm.counsellor'});}
 put('universities','u',{name:'Amity Noida'});
 function delivery(id,status,variant='primary',at,actor=owner){put('upload_batches',id,{user_id:actor,university_id:'u',contact_variant:variant},at);put('leads',id+'a',{batch_id:id,status,email:id+'@example.org',mobile:'0000000000',api_response:'Partner result'},at);}
 const db={execute:async(query,params)=>[sql.prepare(query).all(...params)],query:async()=>{},beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};db.getConnection=async()=>db;return {db,put,delivery,sql};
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

test('CSV exports all pages with exact date, counsellor and result filters',async()=>{
 const f=fixture();for(let i=0;i<1002;i++)f.delivery('push'+i,i===1001?'Fail':'Success',i===1000?'alternate':'primary');
 f.delivery('other','Success','primary',undefined,other);f.delivery('excluded','Duplicate','primary','2024-03-01 05:00:00.000');
 f.sql.prepare("UPDATE lms_records SET data=json_set(data,'$.name',?) WHERE id='push1000a'").run('=IMPORTXML("bad")');
 const input={from:'2024-02-29',to:'2024-02-29',owner};
 let text='';for await(const chunk of counsellorPushCsv(f.db,admin,input))text+=chunk;
 assert.equal(text.split('\r\n').filter(Boolean).length,1003);assert.match(text,/Counsellor login/);assert.match(text,/Alternate primary/);assert.match(text,/"Alternate","Yes"/);assert.match(text,/'=IMPORTXML/);assert.ok(!text.includes('other@example.org'));
 let failed='';for await(const chunk of counsellorPushCsv(f.db,admin,{...input,metric:'failed'}))failed+=chunk;
 assert.equal(failed.split('\r\n').filter(Boolean).length,2);assert.match(failed,/"Fail"/);
 let empty='';for await(const chunk of counsellorPushCsv(f.db,admin,{...input,from:'2024-02-28',to:'2024-02-28'}))empty+=chunk;
 assert.equal(empty.split('\r\n').filter(Boolean).length,1);
 const stream=counsellorPushCsv({}, {role:'user'},input);await assert.rejects(stream.next(),{status:403});f.sql.close();
});

test('university filter applies identically to counters, leads and full CSV',async()=>{
 const f=fixture(),amity='3'.repeat(36),lpu='4'.repeat(36);
 f.put('universities',amity,{name:'Amity Noida'});f.put('universities',lpu,{name:'LPU'});
 f.delivery('a1','Success');f.delivery('a2','Duplicate');f.delivery('l1','Fail');f.delivery('l2','Success','alternate');
 f.sql.prepare("UPDATE lms_records SET data=json_set(data,'$.university_id',?) WHERE collection='upload_batches' AND id LIKE 'a%'").run(amity);
 f.sql.prepare("UPDATE lms_records SET data=json_set(data,'$.university_id',?) WHERE collection='upload_batches' AND id LIKE 'l%'").run(lpu);
 const input={from:'2024-02-29',to:'2024-02-29',university:lpu};
 const overview=await counsellorPushReport(f.db,admin,{...input,action:'push_overview'});const counts=overview.counsellors.find(r=>r.id===owner);
 assert.deepEqual([counts.pushed,counts.success,counts.failed,counts.duplicate,counts.alternate_primary],[2,1,1,0,1]);
 assert.ok(overview.universities.some(u=>u.id===amity));
 const rows=await counsellorPushReport(f.db,admin,{...input,action:'push_leads',owner,metric:'pushed'});assert.equal(rows.total,2);assert.ok(rows.rows.every(r=>r.university==='LPU'&&r.university_id===lpu));
 let csv='';for await(const chunk of counsellorPushCsv(f.db,admin,{...input,owner}))csv+=chunk;
 assert.equal(csv.split('\r\n').filter(Boolean).length,3);assert.ok(!csv.includes('Amity Noida'));assert.match(csv,/"LPU"/);
 const empty=await counsellorPushReport(f.db,admin,{...input,action:'push_leads',owner,metric:'duplicate'});assert.equal(empty.total,0);
 const combined={...input,university:amity+','+lpu+','+amity};
 const both=await counsellorPushReport(f.db,admin,{...combined,action:'push_overview'});
 assert.equal(both.counsellors.find(r=>r.id===owner).pushed,4);
 assert.equal(both.by_university.find(r=>r.owner_id===owner&&r.university_id===amity).duplicate,1);
 assert.equal(both.by_university.find(r=>r.owner_id===owner&&r.university_id===lpu).alternate_primary,1);
 let detail='';for await(const chunk of counsellorPushCsv(f.db,admin,{...combined,owner}))detail+=chunk;
 assert.equal(detail.split('\r\n').filter(Boolean).length,5);
 let comparison='';for await(const chunk of counsellorPushCsv(f.db,admin,{...combined,owner,summary:'1'}))comparison+=chunk;
 assert.equal(comparison.split('\r\n').filter(Boolean).length,2);
 assert.match(comparison,/Amity Noida - Success/);assert.match(comparison,/LPU - Alternate primary/);
 assert.match(comparison,/"2","1","0","1","0","2","1","1","0","1"/);
 await assert.rejects(counsellorPushReport(f.db,admin,{...input,university:'bad',action:'push_overview'}),{status:400});f.sql.close();
});
