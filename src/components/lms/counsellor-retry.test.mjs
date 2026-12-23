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
