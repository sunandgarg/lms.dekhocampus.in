import {assertFollowupReassignment} from './counsellor-followup-report.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {counsellorPushReport,counsellorPushCsv} from './counsellor-push-report.mjs';
const admin={role:'admin'},alice='1'.repeat(36),bob='2'.repeat(36),amity='3'.repeat(36),lpu='4'.repeat(36);
const params={action:'followup_report',from:'2024-02-29',to:'2024-02-29'};
function fixture(t){
 const store=new DatabaseSync(':memory:');t.after(()=>store.close());store.function('JSON_UNQUOTE',v=>v==null?null:String(v));
 store.exec(`CREATE TABLE lms_users(id TEXT,full_name TEXT,email TEXT);CREATE TABLE lms_records(collection TEXT,id TEXT,data TEXT,created_at TEXT,
 record_batch_id AS(json_extract(data,'$.batch_id')),record_university_id AS(json_extract(data,'$.university_id')));`);
 const put=(collection,id,data,at='2024-02-29 05:00:00.000')=>store.prepare('INSERT INTO lms_records(collection,id,data,created_at) VALUES (?,?,?,?)').run(collection,id,JSON.stringify(data),at);
 store.prepare('INSERT INTO lms_users VALUES (?,?,?),(?,?,?)').run(alice,'Alice','alice@example.org',bob,'Bob','bob@example.org');
 put('universities',amity,{name:'Amity Noida'});put('universities',lpu,{name:'LPU'});
 const db={execute:async(sql,args=[])=>[store.prepare(sql).all(...args)],query:async()=>{},beginTransaction:async()=>{},rollback:async()=>{},release:()=>{}};db.getConnection=async()=>db;
 let serial=10;
 const id=()=>String(++serial).padStart(36,'0');
 function add({state='awaiting_details',owner=bob,assignedAt='2024-02-29T04:00:00.000Z',uni=amity,testLead=false,deleted=false,reason='Invalid email',contact='alternate'}={}){
  const leadId=id(),batchId=id(),alternate=state!=='awaiting_details',retry=!['awaiting_details','details_saved'].includes(state);
  put('inbound_leads',leadId,{name:'Student '+serial,email:'student@example.org',mobile:'9876543210',batch_ids:retry?[batchId]:[],extra_data:{is_test_lead:testLead},...(deleted?{deleted_at:'2024-03-01'}:{})});
  put('counsellor_work',leadId,{assigned_to:owner,follow_up_request:'Confirm details',follow_up_requested_at:assignedAt,follow_up_targets:JSON.stringify([{university_id:uni,university:uni===amity?'Amity Noida':'LPU',reason}]),remark_1:'Original remark',remark_1_at:'2024-02-29T03:00:00.000Z',...(alternate?{alternate_email:'alternate@example.org',alternate_mobile:'9876543211'}:{})});
  if(alternate)put('counsellor_work_audit',id(),{lead_id:leadId,by:alice,email:'alice@example.org',at:'2024-02-29T05:00:00.000Z',changes:{alternate_email:'alternate@example.org'}});
  if(retry){
   put('upload_batches',batchId,{user_id:alice,university_id:uni,contact_variant:contact,status:'processing'},'2024-03-01 05:00:00.000');
   if(state!=='retry_pending')put('leads',id(),{batch_id:batchId,status:{success:'Success',failed:'Fail',duplicate:'Duplicate'}[state],email:'alternate@example.org',mobile:'9876543211',extra_data:{inbound_lead_id:leadId},api_response:state==='failed'?'Daily limit exhausted':'Partner '+state},'2024-03-01 05:01:00.000');
  }
  return {leadId,batchId};
 }
 return {db,put,add,store,id};
}
test('follow-up counts, drilldowns and export track exact destinations, saver and retry sender after reassignment',async t=>{
 const f=fixture(t);
 for(const state of ['awaiting_details','details_saved','retry_pending','success','failed','duplicate'])f.add({state});
 f.add({uni:lpu,state:'failed'});f.add({testLead:true});f.add({deleted:true});f.add({assignedAt:'2024-02-28T18:29:59.999Z'});
 const filter={...params,university:amity,owner:bob};
 const report=await counsellorPushReport(f.db,admin,filter);assert.equal(report.total,6);assert.equal(report.counsellors[0].assigned,6);
 for(const state of ['awaiting_details','details_saved','retry_pending','success','failed','duplicate']){
  assert.equal(report.counsellors[0][state],1);
  const detail=await counsellorPushReport(f.db,admin,{...filter,followup_status:state});assert.equal(detail.total,1);assert.equal(detail.rows[0].state,state);
 }
 const row=report.rows.find(r=>r.state==='success');assert.equal(row.counsellor,'Bob');assert.equal(row.alternate_added_by,'Alice');assert.equal(row.retry_by,'Alice');assert.equal(row.alternate_primary,true);assert.equal(row.latest_remark,'Original remark');assert.equal(row.retry_at,'2024-03-01T05:00:00.000Z');
 let csv='';for await(const chunk of counsellorPushCsv(f.db,admin,{...filter,followup:'1',followup_status:'failed'}))csv+=chunk;
 assert.equal(csv.split('\r\n').filter(Boolean).length,2);assert.match(csv,/Alternate details saved by/);assert.match(csv,/"Bob"/);assert.match(csv,/"Alice"/);assert.match(csv,/Daily limit exhausted/);assert.match(csv,/2024-03-01 10:30:00/);assert.ok(!csv.includes('"LPU"'));
});
test('latest retry wins, transport attempts do not inflate counts and unrelated student results are excluded',async t=>{
 const f=fixture(t),item=f.add({state:'failed'});
 f.put('leads',f.id(),{batch_id:item.batchId,status:'Success',extra_data:{inbound_lead_id:item.leadId},api_response:'Accepted'},'2024-03-01 05:02:00.000');
 f.put('leads',f.id(),{batch_id:item.batchId,status:'Duplicate',extra_data:{inbound_lead_id:'other'},api_response:'Other student'},'2024-03-01 06:00:00.000');
 const report=await counsellorPushReport(f.db,admin,params);assert.equal(report.total,1);assert.equal(report.rows[0].result,'Success');assert.equal(report.rows[0].reason,'Accepted');
});
test('pagination and CSV include every matching assignment; CSV escapes spreadsheet formulas',async t=>{
 const f=fixture(t);for(let i=0;i<251;i++)f.add({reason:'=HYPERLINK("bad")'});
 const page=await counsellorPushReport(f.db,admin,{...params,page:'10'});assert.equal(page.total,251);assert.equal(page.rows.length,1);
 let csv='';for await(const chunk of counsellorPushCsv(f.db,admin,{...params,followup:'1'}))csv+=chunk;
 assert.equal(csv.split('\r\n').filter(Boolean).length,252);assert.match(csv,/'=HYPERLINK/);
});
test('admin-only, date/status validation, empty filters and unassigned rows',async t=>{
 const f=fixture(t);f.add({owner:null});
 await assert.rejects(counsellorPushReport(f.db,{role:'user'},params),{status:403});
 await assert.rejects(counsellorPushCsv(f.db,{role:'user'},{...params,followup:'1'}).next(),{status:403});
 await assert.rejects(counsellorPushReport(f.db,admin,{...params,followup_status:'invalid'}),{status:400});
 await assert.rejects(counsellorPushReport(f.db,admin,{...params,from:'2024-02-30'}),{status:400});
 const unassigned=await counsellorPushReport(f.db,admin,{...params,owner:'unassigned'});assert.equal(unassigned.total,1);
 assert.equal((await counsellorPushReport(f.db,admin,{...params,owner:alice})).total,0);
});

test('reassignment accepts pending and failed only and rejects stale owners and completed results',async t=>{
 const f=fixture(t);
 for(const state of ['awaiting_details','details_saved','retry_pending','failed']){
  const item=f.add({state});await assertFollowupReassignment(f.db,[{lead_id:item.leadId,university_id:amity}],bob);
  await assert.rejects(assertFollowupReassignment(f.db,[{lead_id:item.leadId,university_id:amity}],alice),{status:409});
 }
 for(const state of ['success','duplicate']){
  const item=f.add({state});await assert.rejects(assertFollowupReassignment(f.db,[{lead_id:item.leadId,university_id:amity}],bob),{status:409});
 }
 await assert.rejects(assertFollowupReassignment(f.db,[{lead_id:'9'.repeat(36),university_id:amity}],bob),{status:409});
});
