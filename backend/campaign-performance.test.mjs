import test from 'node:test';
import assert from 'node:assert/strict';
import {campaignPerformance,connectMetaReporting,graphRows,metaLeadCount} from './campaign-performance.mjs';

test('unidentified users cannot access reports or credentials',async()=>{
  for(const fn of [campaignPerformance,connectMetaReporting])await assert.rejects(()=>fn({}, {role:'user'},{}),{status:403});
});
test('invalid or inverted dates fail before querying',async()=>{
  await assert.rejects(()=>campaignPerformance({}, {role:'admin'},{from:'2026-02-30',to:'2026-03-01'}),{status:400});
  await assert.rejects(()=>campaignPerformance({}, {role:'admin'},{from:'2026-03-02',to:'2026-03-01'}),{status:400});
});
test('overlapping Meta lead action types are not added together',()=>{
  assert.equal(metaLeadCount([{action_type:'lead',value:'15'},{action_type:'onsite_conversion.lead_grouped',value:'10'}]),15);
  assert.equal(metaLeadCount([{action_type:'onsite_conversion.lead_grouped',value:'0'}]),0);
  assert.equal(metaLeadCount([{action_type:'link_click',value:'30'}]),null);
});
test('Meta pagination reconstructs trusted URL and never follows next URL',async()=>{
  const calls=[];
  const result=await graphRows('act_12345/insights',{},'private',async(url,opts)=>{
    calls.push(String(url));assert.equal(opts.headers.Authorization,'Bearer private');
    return {ok:true,json:async()=>calls.length===1?{data:[{n:1}],paging:{next:'https://untrusted.test?secret=token',cursors:{after:'cursor'}}}:{data:[{n:2}]}};
  });
  assert.equal(result.length,2);assert.ok(calls.every(u=>u.startsWith('https://graph.facebook.com/v27.0/')));assert.ok(calls[1].includes('after=cursor'));
});
test('incomplete pagination fails rather than silently truncating totals',async()=>{
  await assert.rejects(()=>graphRows('act_12345/insights',{},'private',async()=>({ok:true,json:async()=>({data:[],paging:{next:'more',cursors:{after:'same'}}})})),/incomplete/);
});
test('Meta error details and tokens are not exposed',async()=>{
  await assert.rejects(()=>graphRows('act_12345/insights',{},'private',async()=>({ok:false,json:async()=>({error:{code:190,message:'secret private'}})})),e=>e.status===502&&!e.message.includes('private')&&e.message.includes('expired'));
});
test('missing Meta credential stays unavailable and report includes uncapped database aggregates',async()=>{
  const queries=[];const db={execute:async(sql,args)=>{queries.push([sql,args]);
    if(sql.includes("id=?"))return [[]];
    if(sql.includes('MAX(campaign_id)'))return [[{g:'local:test',campaign:'Example',sources:'Website',mediums:'organic',submissions:12001,unique_leads:10000}]];
    if(sql.includes("SELECT r.g"))return [[{g:'local:test',university:'LPU',status:'success',n:7000}]];
    if(sql.includes("'__total__'"))return [[{g:'local:test',unique_leads:10000,accepted:7000,failed:2000,duplicate:500,attempted:9500},{g:'__total__',unique_leads:10000,accepted:7000,failed:2000,duplicate:500,attempted:9500}]];
    return [[]];}};
  const old=process.env.META_ADS_ACCESS_TOKEN;delete process.env.META_ADS_ACCESS_TOKEN;
  try{const r=await campaignPerformance(db,{role:'admin'},{from:'2026-01-01',to:'2026-01-02'});assert.equal(r.campaigns[0].submissions,12001);assert.equal(r.meta.connected,false);assert.equal(r.totals.accepted,7000);assert.equal(queries.find(([sql])=>sql.includes('MAX(campaign_id)'))[1][0],'2025-12-31 18:30:00.000');assert.ok(queries.some(([sql])=>sql.includes('is_test_lead')));}finally{if(old)process.env.META_ADS_ACCESS_TOKEN=old;}
});

test('campaign lead drilldown rejects unidentified users and invalid filters before queries',async()=>{
  const {campaignResultLeads}=await import('./campaign-performance.mjs');
  await assert.rejects(()=>campaignResultLeads({}, {role:'user'},{}),{status:403});
  const valid={from:'2026-12-01',to:'2026-12-02',g:'meta:123456',status:'failed'};
  for(const bad of [{status:'anything'},{g:"' OR 1=1"},{offset:'-1'},{offset:'1.5'}])
    await assert.rejects(()=>campaignResultLeads({}, {role:'admin'},{...valid,...bad}),{status:400});
});
test('campaign drilldown shares summary resolution, paginates and returns only short reasons',async()=>{
  const {campaignResultLeads}=await import('./campaign-performance.mjs');
  const queries=[];
  const db={execute:async(sql,args)=>{queries.push({sql,args});return sql.includes('COUNT(*) total')?[[{total:102,contacts:81}]]:[[{
    student:'contact',university:'LPU',response:'{"message":"Already registered"}',name:'Student'
  }]];}};
  const result=await campaignResultLeads(db,{role:'admin'},{from:'2026-12-01',to:'2026-12-02',g:'meta:123456',status:'duplicate',offset:100});
  assert.equal(result.next,101);assert.equal(result.contacts,81);
  assert.equal(result.rows[0].reason,'Already registered');assert.equal(result.rows[0].response,undefined);
  assert.match(queries[1].sql,/FIRST_VALUE\(l.id\)/);
  assert.match(queries[1].sql,/LIMIT 100 OFFSET 100/);
  assert.deepEqual(queries[1].args.slice(-2),['meta:123456','duplicate']);
});

test('drilldown supplies exact delivery IDs and only retryable failed records',async()=>{
  const {campaignResultLeads}=await import('./campaign-performance.mjs');
  for(const [status,original_status,retryable] of [['failed','Fail',true],['failed','Needs_Review',true],['failed','Retried',false],['success','Success',false],['duplicate','Duplicate',false]]){
    const db={execute:async(sql)=>sql.includes('COUNT(*) total')?[[{total:1,contacts:1}]]:[[{lead_id:'saved-delivery-id',university_id:'original-university',status,original_status}]]};
    const page=await campaignResultLeads(db,{role:'admin'},{from:'2026-12-01',to:'2026-12-02',g:'meta:123456',status});
    assert.equal(page.rows[0].retryable,retryable);
    assert.equal(page.rows[0].lead_id,'saved-delivery-id');
    assert.equal(page.rows[0].university_id,'original-university');
  }
});

test('connecting accounts preserves other accounts and updates only matching credentials',async()=>{
 const {mergeReportingConnections}=await import('./campaign-performance.mjs');
 assert.deepEqual(mergeReportingConnections([{id:'11111',token:'old'},{id:'22222',token:'keep'}],[{id:'11111',token:'new'}]),[{id:'11111',token:'new'},{id:'22222',token:'keep'}]);
});
test('prepaid invoice check never claims zero payments or exposes credentials',async()=>{
 const {metaBillingStatus}=await import('./campaign-performance.mjs');
 const r=await metaBillingStatus('1331452808749081','MCA','private','2026-12-01','2026-12-23',async url=>({ok:true,json:async()=>String(url).includes('business_invoices')?{data:[]}:{business:{id:'1597574891584712'},is_prepay_account:true}}));
 assert.equal(r.status,'checked');assert.equal(r.prepaid,true);assert.deepEqual(r.invoices,[]);assert.match(r.message,/not synced/);assert.ok(!JSON.stringify(r).includes('private'));
});
test('billing only attributes invoices explicitly linked to this account',async()=>{
 const {metaBillingStatus}=await import('./campaign-performance.mjs');
 const r=await metaBillingStatus('12345','Account','secret','2026-12-01','2026-12-23',async url=>({ok:true,json:async()=>String(url).includes('business_invoices')?{data:[{id:'ours',ad_account_ids:['12345'],payment_status:'PAID'},{id:'other',ad_account_ids:['99999']},{id:'unknown'}]}:{business:{id:'55555'},is_prepay_account:false}}));
 assert.deepEqual(r.invoices.map(i=>i.id),['ours']);
});
test('billing permission errors are unavailable rather than empty successful sync',async()=>{
 const {metaBillingStatus}=await import('./campaign-performance.mjs');
 const r=await metaBillingStatus('12345','Account','secret','2026-12-01','2026-12-23',async()=>({ok:false,json:async()=>({error:{message:'secret'}})}));
 assert.equal(r.status,'unavailable');assert.ok(!JSON.stringify(r).includes('secret'));
});

test('Meta alerts distinguish temporary limits from expired credentials without exposing raw errors',async()=>{
 const {metaErrorReason}=await import('./campaign-performance.mjs');
 assert.match(metaErrorReason({code:190,message:'private'},400),/expired/);
 assert.match(metaErrorReason({code:4,message:'private'},400),/no reconnection/);
 assert.match(metaErrorReason({is_transient:true},503),/temporarily/);
});


test('operations can view campaign reports but cannot request exports; counsellors cannot view',async()=>{
 const {requireCampaignViewer}=await import('./campaign-performance.mjs');
 const database=permission=>({execute:async(sql,args)=>{assert.equal(args[0],'user_permissions');return [[{data:{permission}}]];}});
 for(const permission of ['lead-push','lead-push.upload','*']){
  await requireCampaignViewer(database(permission),{id:'ops',role:'user'},{});
  for(const input of [{download:'1'},{export:'csv'},{format:'csv'}])await assert.rejects(requireCampaignViewer(database(permission),{id:'ops',role:'user'},input),{status:403});
 }
 await assert.rejects(requireCampaignViewer(database('crm.counsellor'),{id:'c',role:'user'},{}),{status:403});
});
test('operations result detail keeps mobile masked and disables retry while retaining university reason',async()=>{
 const {campaignResultLeads}=await import('./campaign-performance.mjs');
 const db={execute:async(sql,args)=>args?.[0]==='user_permissions'?[[{data:{permission:'lead-push'}}]]:sql.includes('COUNT(*) total')?[[{total:1,contacts:1}]]:[[{lead_id:'delivery',student:'hashed-contact',status:'failed',original_status:'Fail',name:'Student',email:'student@example.com',mobile:'9876501234',university:'LPU',response:'{"message":"Course missing"}'}]]};
 const page=await campaignResultLeads(db,{id:'ops',role:'user'},{from:'2026-12-01',to:'2026-12-02',g:'meta:123456',status:'failed'});
 assert.equal(page.rows[0].mobile,'9***4');assert.equal(page.rows[0].retryable,false);assert.equal(page.rows[0].university,'LPU');assert.equal(page.rows[0].reason,'Course missing');assert.equal(page.rows[0].email,'student@example.com');
});

test('Operations cannot open non-Meta campaign results even by a direct API request',async()=>{
 const {campaignResultLeads}=await import('./campaign-performance.mjs');
 const db={execute:async(sql,args)=>{assert.equal(args[0],'user_permissions');return [[{data:{permission:'lead-push'}}]];}};
 for(const g of ['google:123:456','microsoft:123:456','local:'+'a'.repeat(64)])await assert.rejects(campaignResultLeads(db,{id:'ops',role:'user'},{from:'2026-12-28',to:'2026-12-28',g,status:'success'}),{status:403});
});
test('Meta-only aggregate scope filters all four queries and cannot reuse admin cached totals',async()=>{
 const {intakePerformance}=await import('./campaign-performance.mjs');
 const queries=[];const db={execute:async(sql)=>{queries.push(sql);return [[]];}};
 await intakePerformance(db,'2026-12-25','2026-12-25',false);
 assert.equal(queries.length,4);assert.ok(queries.every(sql=>!sql.includes("LIKE 'meta:%'")));
 queries.length=0;
 await intakePerformance(db,'2026-12-25','2026-12-25',true);
 assert.equal(queries.length,4);assert.ok(queries.every(sql=>sql.includes("LIKE 'meta:%'")));
});

test('concurrent reports share one aggregation and failed queries can retry',async()=>{
 const {intakePerformance}=await import('./campaign-performance.mjs');
 let calls=0,release;
 const gate=new Promise(r=>{release=r;});
 const db={execute:async()=>{calls++;await gate;return [[]];}};
 const a=intakePerformance(db,'2026-12-27','2026-12-28',true);
 const b=intakePerformance(db,'2026-12-27','2026-12-28',true);
 release();await Promise.all([a,b]);assert.equal(calls,4);
 await intakePerformance(db,'2026-12-27','2026-12-28',true);assert.equal(calls,4);
 let fail=true;const broken={execute:async()=>{if(fail)throw Error('temporary');return [[]];}};
 await assert.rejects(intakePerformance(broken,'2026-12-27','2026-12-28'),/temporary/);
 fail=false;await intakePerformance(broken,'2026-12-27','2026-12-28');
});

test('campaign counts distinguish received leads from excluded tests without changing quality denominators',async()=>{
 const {intakePerformance}=await import('./campaign-performance.mjs');const calls=[];
 const db={execute:async(sql)=>{calls.push(sql);if(sql.includes('MAX(campaign_id)'))return [[{g:'meta:123456',received_total:13,test_excluded:2,submissions:11,unique_leads:11}]];return [[]];}};
 const report=await intakePerformance(db,'2026-12-29','2026-12-29',true);
 assert.equal(report.campaigns[0].received_total,13);assert.equal(report.campaigns[0].test_excluded,2);assert.equal(report.campaigns[0].submissions,11);
 assert.match(calls[0],/SUM\(is_test=0\) submissions/);
 assert.match(calls[0],/COUNT\(DISTINCT CASE WHEN is_test=0 THEN student END\)/);
 assert.ok(calls.slice(1).every(sql=>sql.includes("<> 'true'")));
});
