import test from 'node:test';
import assert from 'node:assert/strict';
import {campaignRows,moneyByCurrency,nextAction} from '../src/components/dashboard/campaign-report-model.ts';
const counts={unique_leads:10,accepted:7,failed:2,duplicate:3,attempted:10};
const base={...counts,g:'meta:12345678',campaign_id:'12345678',campaign:'CODE',original_campaign:'JEE Delhi',connection_name:'Facebook',sources:['DMF100'],mediums:['DC'],submissions:12,universities:[]};
const report={campaigns:[base],totals:counts,daily:[],generated_at:'',costs:{profiles:[],entries:[]},meta:{connected:true,accounts:[],campaigns:[],errors:[]}};
test('paid campaigns include non-Meta paid mediums; unknown is not silently treated free',()=>{
  const rows=campaignRows({...report,campaigns:[base,{...base,g:'local:google',campaign_id:null,mediums:['cpc']},{...base,g:'local:web',campaign_id:null,mediums:['organic']}]});
  assert.deepEqual(rows.map(r=>r.kind),['paid','paid','unknown']);assert.equal(rows[0].costOrigin,'missing');
});
test('manual costs cover chosen entries; currencies stay separate; campaigns with no leads remain visible',()=>{
  const rows=campaignRows({...report,campaigns:[],costs:{profiles:[{g:'manual:x',name:'Agency',channel:'Agency',kind:'paid'}],entries:[{g:'manual:x',day:'2026-12-20',amount:100,currency:'INR'},{g:'manual:x',day:'2026-12-21',amount:5,currency:'USD'}]}});
  assert.equal(rows[0].submissions,0);assert.equal(rows[0].enteredDays,2);assert.deepEqual(moneyByCurrency(rows),{INR:100,USD:5});assert.equal(nextAction(rows[0]).text,'Check lead connection');
});
test('automatic spending supersedes manual entries instead of double counting',()=>{
  const rows=campaignRows({...report,meta:{...report.meta,campaigns:[{campaign_id:base.campaign_id,spend:200,currency:'INR'}]},costs:{profiles:[],entries:[{g:base.g,amount:100,currency:'INR',day:'2026-12-20'}]}});
  assert.deepEqual(moneyByCurrency(rows),{INR:200});assert.equal(rows[0].ignoredEntries,true);assert.equal(rows[0].name,'JEE Delhi');
});
test('renamed codes do not merge unrelated campaign IDs',()=>{
  const rows=campaignRows({...report,campaigns:[base,{...base,g:'meta:87654321',campaign_id:'87654321'}],meta:{...report.meta,campaigns:[{campaign_id:'87654321',spend:80,currency:'INR'}]}});
  assert.equal(rows[0].costOrigin,'missing');assert.equal(rows[1].costs[0].amount,80);
});
