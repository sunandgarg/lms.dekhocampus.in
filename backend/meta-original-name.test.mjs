import test from 'node:test';
import assert from 'node:assert/strict';
import {processLead} from './lead-processor.mjs';
import {normalizeGenericLead} from './generic-inbound.mjs';
import {testLeadReason} from './test-leads.mjs';

for(const original of ['زياد.','🌷'])test(`generated fallback retains original-name classification through delivery history: ${original}`,async t=>{
 const raw={name:original,email:'aman@gmail.com',mobile:'7380535372'};
 const {lead,extra}=normalizeGenericLead(raw,{source_label:'Facebook Lead Ads',field_map:{}});
 assert.equal(lead.name,'Student');
 assert.equal(testLeadReason({...lead,original_name:extra.original_name}),'');
 const inbound={...lead,extra_data:extra};
 const batch={execution_mode:'browser',status:'processing',total_leads:1};
 const university={api_url:'https://partner.example.com/leads',api_type:'generic',column_mapping:{}};
 const saved=[];
 const execute=async(sql,params)=>{
  if(sql.startsWith('SELECT'))return [[{data:params?.[0]==='upload_batches'?batch:params?.[0]==='inbound_leads'?inbound:university}]];
  if(sql.includes('INSERT INTO lms_records')&&params?.[0]==='leads')saved.push(JSON.parse(params[2]));
  return [[]];
 };
 const db={execute,getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}})};
 const mock=t.mock.method(globalThis,'fetch',async()=>new Response('{"success":true}',{status:200}));
 const result=await processLead({db,s3:{send:async()=>{}},bucket:'mock-only',userId:'303670cf-d907-4d52-afb7-876935cb2a3a',task:{universityId:'d761817d-acba-4aad-bd2f-f173502996d7',batchId:'5fcce38a-97ba-4f97-a457-d8ab5fd73173',leadIndex:0,leadData:{name:lead.name,email:lead.email,mobile:lead.mobile,inbound_lead_id:'8fcd3a63-e4fa-44e3-afe1-205c87d662d9'}}});
 assert.equal(mock.mock.callCount(),1);
 assert.equal(result.status,'Success');
 assert.equal(saved[0].extra_data.original_name,original);
 assert.notEqual(saved[0].extra_data.is_test_lead,true);
 assert.equal(JSON.parse(mock.mock.calls[0].arguments[1].body).original_name,undefined);
});
