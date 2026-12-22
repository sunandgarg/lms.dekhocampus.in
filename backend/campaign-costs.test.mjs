import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCampaignCost,saveCampaignCost} from './campaign-costs.mjs';
const input={g:`local:${'a'.repeat(64)}`,name:'Google JEE',channel:'Google Ads',kind:'paid',spend:{day:'2026-12-21',amount:'1500.25',currency:'INR'}};
test('validate spending, real past dates, precision and campaign classification',()=>{
  assert.equal(validateCampaignCost(input,'2026-12-22').spend.amount,1500.25);
  for(const amount of ['-1','1.001','NaN','1e3',''])assert.throws(()=>validateCampaignCost({...input,spend:{...input.spend,amount}},'2026-12-22'));
  assert.throws(()=>validateCampaignCost({...input,spend:{...input.spend,day:'2026-12-23'}},'2026-12-22'));
  assert.throws(()=>validateCampaignCost({...input,spend:{...input.spend,day:'2026-02-30'}},'2026-12-22'));
  assert.throws(()=>validateCampaignCost({...input,kind:'unpaid'},'2026-12-22'));
});
test('non-admin cannot save costs or labels',async()=>{await assert.rejects(()=>saveCampaignCost({}, {role:'user'},input),{status:403});});
test('repeat saves replace same daily entry, record previous amount and use schema-safe IDs',async()=>{
  const records=new Map();const audit=[];let committed=0;
  const c={beginTransaction:async()=>{},commit:async()=>{committed++;},rollback:async()=>{},release:()=>{},execute:async(sql,args)=>{
    const [collection,id,data]=args;assert.ok(id.length<=36);
    const key=collection+'|'+id;
    if(sql.startsWith('SELECT'))return [records.has(key)?[{data:records.get(key)}]:[]];
    records.set(key,JSON.parse(data));if(collection==='_campaign_reporting_changes')audit.push(JSON.parse(data));return [{}];
  }};
  const db={getConnection:async()=>c};
  await saveCampaignCost(db,{id:'admin-1',role:'admin'},input);
  await saveCampaignCost(db,{id:'admin-1',role:'admin'},{...input,spend:{...input.spend,amount:'2000'}});
  assert.equal(committed,2);assert.equal([...records.keys()].filter(k=>k.startsWith('_campaign_reporting_daily_costs')).length,1);
  assert.equal(audit[1].previous_spend.amount,1500.25);assert.equal(audit[1].spend.amount,2000);assert.equal(audit[1].user_id,'admin-1');
});
