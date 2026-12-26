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

const {campaignHighlights}=await import('../src/components/dashboard/campaign-report-model.ts');
const ranked=(g,spend,leads,currency='INR',extra={})=>({...base,g,name:g,kind:'paid',costOrigin:'automatic',enteredDays:0,costs:[{currency,amount:spend}],submissions:leads,...extra});
test('summary finds cheapest CPL, not lowest spending; flags expensive leads using peer average',()=>{
  const result=campaignHighlights([ranked('good',1000,100),ranked('costly',500,10),ranked('mid',600,30)],7).groups[0];
  assert.equal(result.best[0].g,'good');assert.equal(result.lowest,10);assert.equal(result.check.campaign.g,'costly');assert.equal(result.check.peerCpl,1600/130);
});
test('no arbitrary winner with too little data; zero-lead spend is a connection check',()=>{
  const result=campaignHighlights([ranked('few',100,1),ranked('enough',100,10),ranked('none',300,0)],7).groups[0];
  assert.deepEqual(result.best,[]);assert.equal(result.check.reason,'no_leads');assert.equal(result.early,1);
});
test('missing, partial, zero and mixed currency costs cannot win; currencies stay separate',()=>{
  const result=campaignHighlights([ranked('inr',100,10),ranked('usd',10,10,'USD'),ranked('partial',10,100,'INR',{costOrigin:'entered',enteredDays:1}),ranked('missing',1,100,'INR',{costs:[]}),ranked('zero',0,100),ranked('mixed',1,100,'INR',{costs:[{currency:'INR',amount:1},{currency:'USD',amount:1}]})],7);
  assert.equal(result.excluded,4);assert.equal(result.groups.length,2);assert.ok(result.groups.every(g=>g.best.length===0));
});
test('equal costs tie without a false red flag; complete manual costs can be compared',()=>{
  const result=campaignHighlights([ranked('a',100,10),ranked('b',200,20,'INR',{costOrigin:'entered',enteredDays:7})],7).groups[0];
  assert.equal(result.best.length,2);assert.equal(result.check,null);
});

const {campaignQualityHighlights,qualityMetrics}=await import('../src/components/dashboard/campaign-report-model.ts');
const qualityRow=(g,spend,leads,accepted,extra={})=>ranked(g,spend,leads,'INR',{unique_leads:leads,accepted,resolved:leads,attempted:leads,...extra});
test('quality winner uses accepted-contact cost instead of cheap enquiries',()=>{
  const r=campaignQualityHighlights([qualityRow('cheap but rejected',100,100,5),qualityRow('better accepted value',300,30,25)],7).groups[0];
  assert.equal(r.best[0].g,'better accepted value');assert.equal(r.lowest,12);assert.equal(r.check.campaign.g,'cheap but rejected');assert.equal(r.cheapest.g,'cheap but rejected');
});
test('pending and uncertain results cannot generate a poor-quality flag',()=>{
  const r=campaignQualityHighlights([qualityRow('pending',500,100,0,{resolved:10}),qualityRow('review',500,100,0,{resolved:undefined}),qualityRow('ready',100,10,8)],7).groups[0];
  assert.equal(r.check,null);assert.equal(r.best.length,0);assert.equal(r.notReady,2);
});
test('zero accepted after confirmed outcomes requires checking but never displays infinite CPA',()=>{
  const c=qualityRow('duplicates',100,10,0,{duplicate:10});
  const r=campaignQualityHighlights([c,qualityRow('good',100,10,8)],7).groups[0];
  assert.equal(r.check.reason,'no_accepted');assert.equal(r.check.cpa,null);assert.deepEqual(qualityMetrics(c).costPerAccepted,[]);
});
test('quality counts use distinct contacts and do not add overlapping university outcomes',()=>{
  const q=qualityMetrics(qualityRow('overlap',1200,10,6,{submissions:12,failed:7,duplicate:8,resolved:9}));
  assert.equal(q.acceptanceRate,.6);assert.equal(q.costPerAccepted[0].amount,200);assert.equal(q.notAccepted,4);assert.equal(q.waiting,1);assert.equal(q.repeats,2);
});
test('quality ranking excludes partial costs, separates currencies and keeps ties',()=>{
  const r=campaignQualityHighlights([qualityRow('a',100,10,5),qualityRow('b',200,20,10),qualityRow('partial',1,100,90,{costOrigin:'entered',enteredDays:1}),qualityRow('USD',1,100,90,{costs:[{currency:'USD',amount:1}]})],7);
  assert.equal(r.excluded,1);assert.equal(r.groups[0].best.length,2);assert.equal(r.groups[1].best.length,0);
});

test('search campaign costs join by provider/account/campaign, not matching Meta ID or name',()=>{
 const search={g:'google:1234567890:12345678',provider:'google',account_id:'1234567890',account_name:'DC',campaign_id:'12345678',campaign:'JEE',currency:'INR',spend:300,complete:true,fresh:true};
 const rows=campaignRows({...report,campaigns:[{...base,g:search.g,campaign_id:null}],search_ads:{accounts:[],campaigns:[search],links:[]}});
 assert.equal(rows.length,1);assert.equal(rows[0].costs[0].amount,300);assert.equal(rows[0].channel,'Google Ads');assert.equal(rows[0].meta,undefined);
 const partial=campaignRows({...report,campaigns:[],search_ads:{accounts:[],campaigns:[{...search,complete:false}],links:[]}})[0];assert.equal(partial.costOrigin,'partial');assert.equal(nextAction(partial).text,'Sync selected dates');
});
