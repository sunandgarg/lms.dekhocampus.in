import test from 'node:test';
import assert from 'node:assert/strict';
import {canRetryPush,uniquePushRetries,pushRetryResult,retryReason} from './counsellor-retry.ts';
const row={id:'old',university_id:'amity',university:'Amity Noida',name:'Student',email:'student@example.org',mobile:'9876543210',status:'Fail'};
test('only failed or daily-quota deliveries can be selected; uncertain, successful and retried ones cannot',()=>{
 for(const status of ['Fail','failed','DLL_Blocked'])assert.equal(canRetryPush({...row,status}),true);
 for(const status of ['Success','Duplicate','Retried','Needs_Review','Retrying','Rate_Limited'])assert.equal(canRetryPush({...row,status}),false);
});
test('selection deduplicates contacts within a university without changing their original delivery IDs or destinations',()=>{
 const repeated={...row,id:'old2',email:' Student@example.org ',mobile:'+91 9876543210'};
 const lpu={...row,id:'lpu-old',university_id:'lpu',university:'LPU'};
 assert.deepEqual(uniquePushRetries([row,repeated,lpu,{...row,id:'accepted',status:'Success'}]),[row,lpu]);
});
test('results retain the student and original university, including queued and skipped outcomes',()=>{
 for(const status of ['Success','Fail','Duplicate','Rate_Limited']){
  const result=pushRetryResult(row,[{lead_id:'other',status:'Fail'},{lead_id:row.id,status,batch_id:'new-batch',reason:'Partner reason'}]);
  assert.equal(result.status,status);assert.equal(result.row.university,'Amity Noida');assert.equal(result.batchId,'new-batch');assert.equal(result.reason,'Partner reason');
 }
 assert.equal(pushRetryResult(row,[]).status,'Skipped');
 assert.equal(pushRetryResult(row,[{lead_id:row.id,skipped:true}]).status,'Skipped');
 assert.equal(retryReason('{"response":"{\\"message\\":\\"Accepted\\"}"}'),'Accepted');
});

test('retry CSV includes counsellor, exact outcomes and IST request time, escapes cells and preserves queued timestamps',async()=>{
 const {retryResultsCsv}=await import('./counsellor-retry.ts');
 const at='2026-12-23T20:00:00.000Z';
 const outcomes=['Success','Fail','Duplicate','Rate_Limited'].map((status,i)=>pushRetryResult({...row,id:String(i),name:'=SUM(1,2)',variant:'alternate'},[{lead_id:String(i),status,reason:'Reason, with "quotes"\nand newline',batch_id:'batch'+i}],at));
 const csv=retryResultsCsv(outcomes,{name:'Meera',email:'meera@example.org'},{from:'2026-12-20',to:'2026-12-23'});
 assert.ok(csv.startsWith('\uFEFF"Counsellor name"'));
 for(const status of ['Success','Failed','Duplicate','Queued - rate limit'])assert.ok(csv.includes('"'+status+'"'));
 assert.equal((csv.match(/2026-12-24 01:30:00/g)||[]).length,4);
 assert.match(csv,/"Meera","meera@example.org"/);
 assert.ok(csv.includes('"\'=SUM(1,2)"'));
 assert.ok(csv.includes('"Reason, with ""quotes""\nand newline"'));
 assert.ok(csv.includes('"Alternate","Yes"'));
 assert.equal(outcomes[3].requestedAt,at);
});


test('failure assignment only includes linked failed contacts and assigns each incoming lead once',async()=>{
 const {canAssignRetry,retryAssignmentIds}=await import('./counsellor-retry.ts');
 const inbound='7'.repeat(36);
 const failed=pushRetryResult({...row,inbound_id:inbound},[{lead_id:row.id,status:'Fail'}]);
 const another={...failed,leadId:'another',row:{...failed.row,university:'LPU'}};
 const success={...failed,leadId:'success',status:'Success'};
 const duplicate={...failed,leadId:'duplicate',status:'Duplicate'};
 const queued={...failed,leadId:'queued',status:'Rate_Limited'};
 const unlinked={...failed,leadId:'unlinked',row:{...row}};
 assert.equal(canAssignRetry(unlinked),false);
 assert.deepEqual(retryAssignmentIds([failed,another,success,duplicate,queued,unlinked],['old','another','success','duplicate','queued','unlinked']),[inbound]);
 assert.deepEqual(retryAssignmentIds([failed],[]),[]);
});
