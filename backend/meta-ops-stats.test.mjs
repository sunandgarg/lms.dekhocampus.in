import test from 'node:test';
import assert from 'node:assert/strict';
import {metaOpsStats} from './meta-ops-stats.mjs';
function db(permission){return {execute:async(sql,args)=>{
 if(args?.[0]==='user_permissions')return [[{data:{permission}}]];
 if(sql.includes("collection='_meta_spend_sync'"))return [[{data:{status:'ok',token:'SECRET',accounts:{a:{name:'Account',last_success_at:'2026-12-28T00:00:00Z',token:'SECRET'}},invoices:['PRIVATE']}}]];
 if(sql.includes("collection='_meta_spend_daily'")){assert.deepEqual(args,['2026-12-28','2026-12-28']);return [[{data:{account_id:'a',account_name:'Account',day:'2026-12-28',campaigns:[{campaign_id:'c',campaign:'Meta campaign',currency:'INR',spend:100,meta_leads:2,clicks:10,impressions:100,token:'SECRET',email:'PRIVATE'}]}}]];}
 throw Error('Unexpected query');
}};}
test('lead push users receive only Meta statistics, without secrets or lead/billing data',async()=>{
 const report=await metaOpsStats(db('lead-push.upload'),{id:'ops',role:'user'},{from:'2026-12-28',to:'2026-12-28'});
 assert.equal(report.campaigns[0].spend,100);assert.equal(report.campaigns[0].meta_leads,2);
 assert.doesNotMatch(JSON.stringify(report),/SECRET|PRIVATE|invoice|token|email/);
});
test('unrelated counsellor permissions do not grant Meta statistics',async()=>{
 await assert.rejects(metaOpsStats(db('crm.counsellor'),{id:'c',role:'user'},{from:'2026-12-28',to:'2026-12-28'}),e=>e.status===403);
});
test('invalid dates are rejected before reading advertising snapshots',async()=>{
 await assert.rejects(metaOpsStats(db('lead-push'),{id:'ops',role:'user'},{from:'bad',to:'bad'}));
});

test('partially missing Meta lead counts remain marked incomplete',async()=>{
 const database={execute:async(sql)=>sql.includes("collection='_meta_spend_sync'")?[[{data:{status:'ok'}}]]:[[{data:{account_id:'a',day:'2026-12-28',campaigns:[{campaign_id:'c',currency:'INR',spend:20,meta_leads:2},{campaign_id:'c',currency:'INR',spend:30,meta_leads:null}]}}]]};
 const report=await metaOpsStats(database,{role:'admin'},{from:'2026-12-28',to:'2026-12-28'});
 assert.equal(report.campaigns[0].spend,50);
 assert.equal(report.campaigns[0].leads_reported,false);
});
