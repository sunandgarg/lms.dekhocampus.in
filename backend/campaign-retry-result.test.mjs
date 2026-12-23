import test from 'node:test';
import assert from 'node:assert/strict';
import {campaignRetryResult} from '../src/components/dashboard/campaign-retry-result.ts';

test('campaign retry displays confirmed partner outcomes and their reasons',()=>{
  for(const [status,tone] of [['Success','success'],['Fail','failed'],['failed','failed'],['Duplicate','duplicate']]){
    const result=campaignRetryResult({results:[{status,reason:'Partner reason'}]});
    assert.equal(result.tone,tone);assert.equal(result.reason,'Partner reason');
  }
});
test('skips and uncertain outcomes never become false success or failure',()=>{
  assert.equal(campaignRetryResult({results:[]}).tone,'skipped');
  assert.equal(campaignRetryResult({results:[{skipped:true,reason:'Already accepted'}]}).reason,'Already accepted');
  for(const status of ['Needs_Review','Rate_Limited','DLL_Blocked','Cancelled','']){
    assert.equal(campaignRetryResult({results:[{status}]}).tone,'review');
  }
});
