import test from 'node:test';
import assert from 'node:assert/strict';
import { destinationDecision, queueMatchingAutomations, queueSelectedLeads } from './all-leads-push.mjs';

const university = '7c94e1dd-c102-48cc-894b-c72e147c6a53';
const lead = '303670cf-d907-4d52-afb7-876935cb2a3a';

test('accepted and duplicate partner results cannot be sent again', () => {
  for (const status of ['Success', 'Duplicate']) {
    assert.equal(destinationDecision([], [{ university_id: university, status }], university), 'already_delivered');
  }
  assert.equal(destinationDecision([{ university_id: university, status: 'processing' }], [], university), 'in_progress_or_review');
  assert.equal(destinationDecision([], [{ university_id: university, status: 'Needs_Review' }], university), 'in_progress_or_review');
});

test('a failed result remains eligible with no manual retry cap', () => {
  assert.equal(destinationDecision([{ university_id: university, status: 'completed' }],
    [{ university_id: university, status: 'Fail', retry_count: 200 }], university), 'queue');
});

test('selection validation rejects oversized and malformed requests before reading the database', async () => {
  await assert.rejects(queueSelectedLeads({}, { id: lead }, {
    lead_ids: Array.from({ length: 101 }, (_, index) => `${index}`), university_ids: [university],
  }), /Choose up to 100 leads/);
  await assert.rejects(queueSelectedLeads({}, { id: lead }, { lead_ids: ['bad'], university_ids: [university] }),
    /Choose up to 100 leads/);
});

test('marked testing leads cannot be queued to a university', async () => {
  const person = { id: lead, extra_data: { is_test_lead: true } };
  const connection = { beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    execute: async () => [[{ data: person }]] };
  const db = { getConnection: async () => connection,
    execute: async (_sql, values) => values[0] === 'universities'
      ? [[{ data: { id: university, column_mapping: {} } }]] : [] };
  await assert.rejects(queueSelectedLeads(db, { id: lead }, { lead_ids: [lead], university_ids: [university] }),
    /Testing leads cannot be pushed/);
});

test('selected push skips a contact already accepted from another batch', async () => {
  const person = { id: lead, name: 'Aman Sharma', email: 'aman@example.com', mobile: '+91 9876543210', batch_ids: [] };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, values) => {
      if (sql.includes('FOR UPDATE')) return [[{ data: person }]];
      if (sql.includes("collection = 'inbound_leads' AND record_email")) return [[{ data: person }]];
      if (sql.includes("collection = 'leads'")) return [[{ data: { university_id: university,
        mobile: '9876543210', status: 'Success' } }]];
      if (values[0] === 'inbound_routing_rules') return [[]];
      if (sql.startsWith('UPDATE lms_records')) return [{ affectedRows: 1 }];
      throw new Error('An accepted contact must not be queued');
    } };
  const db = { getConnection: async () => connection,
    execute: async (sql, values) => values[0] === 'universities'
      ? [[{ data: { id: university, column_mapping: {} } }]] : (() => { throw new Error(sql); })() };
  const result = await queueSelectedLeads(db, { id: lead }, { lead_ids: [lead], university_ids: [university] });
  assert.equal(result.already_delivered, 1);
  assert.equal(result.queued, 0);
  assert.deepEqual(result.by_university[university], {
    queued: 0, already_delivered: 1, in_progress_or_review: 0,
  });
});

test('running matching automations includes all active destinations and skips an accepted contact', async () => {
  const person = { id: lead, name: 'Aman Sharma', email: 'aman@example.com', mobile: '9876543210',
    source: '27L', campaign: 'Test', batch_ids: [] };
  const rule = { id: '9ac9c4ad-f6c1-4719-b98c-9b538db7fa0e', name: 'All leads', status: 'Active',
    destination_ids: [university], conditions: [], exclude_conditions: [] };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, values) => {
      if (sql.includes('FOR UPDATE')) return [[{ data: person }]];
      if (sql.includes("collection = 'inbound_leads' AND record_email")) return [[{ data: person }]];
      if (sql.includes("collection = 'leads'")) return [[{ data: { university_id: university,
        mobile: '9876543210', status: 'Success' } }]];
      if (values?.[0] === 'inbound_routing_rules') return [[{ data: rule }]];
      if (sql.startsWith('UPDATE lms_records')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected query: ${sql}`);
    } };
  const db = { getConnection: async () => connection,
    execute: async (sql, values) => {
      if (values?.[0] === 'inbound_leads') return [[{ data: person }]];
      if (values?.[0] === 'inbound_routing_rules') return [[{ data: rule }]];
      if (values?.[0] === 'universities') return [[{ data: { id: university, column_mapping: {} } }]];
      throw new Error(`Unexpected query: ${sql}`);
    } };
  const result = await queueMatchingAutomations(db, { id: lead }, { lead_ids: [lead] });
  assert.equal(result.queued, 0);
  assert.equal(result.already_delivered, 1);
  assert.equal(result.no_matching_rules, 0);
  assert.equal(result.by_university[university].already_delivered, 1);
});

test('running automations leaves a lead alone when no active rule matches', async () => {
  const db = { execute: async (_sql, values) => {
    if (values?.[0] === 'inbound_leads') return [[{ data: { id: lead, source: '27A', batch_ids: [] } }]];
    if (values?.[0] === 'inbound_routing_rules') return [[]];
    throw new Error('No university should be queued');
  } };
  const result = await queueMatchingAutomations(db, { id: lead }, { lead_ids: [lead] });
  assert.equal(result.queued, 0);
  assert.equal(result.no_matching_rules, 1);
});

test('alternate push keeps the same student ID and primary contact while queueing the saved alternate',async()=>{
 const person={id:lead,name:'Aman Sharma',email:'primary@example.org',mobile:'9876543210',batch_ids:[],state:'Delhi'};
 let task,batch;
 const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},execute:async(sql,v)=>{
  if(sql.includes('FOR UPDATE'))return [[{data:person}]];
  if(sql.includes("collection='counsellor_work'"))return [[{data:{assigned_to:lead}}]];
  if(sql.includes('record_email ='))return [[]];
  if(v?.[0]==='inbound_routing_rules')return [[]];
  if(v?.[0]==='upload_batches'){batch=JSON.parse(v[2]);return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO lms_lead_queue')){task=JSON.parse(v[1]);return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE lms_records'))return [{affectedRows:1}];
  throw new Error(sql);
 }};
 const db={getConnection:async()=>connection,execute:async()=>[[{data:{id:university,column_mapping:{}}}]]};
 const result=await queueSelectedLeads(db,{id:lead,role:'user'},{lead_ids:[lead],university_ids:[university]},{contact:{name:'Aman Sharma',email:'alternate@example.org',mobile:'9876543211'},variant:'alternate'});
 assert.equal(result.queued,1);assert.equal(task.leadData.inbound_lead_id,lead);assert.equal(task.leadData.email,'alternate@example.org');assert.equal(task.leadData.state,'Delhi');assert.equal(person.email,'primary@example.org');assert.equal(batch.contact_variant,'alternate');assert.equal(batch.contact_email,undefined);
});

test('Pronto queues private contacts and links only delivery IDs to the original campaign', async () => {
  const originalId='404670cf-d907-4d52-afb7-876935cb2a3a';
  const original={id:originalId,name:'Indresh Vikram Singh',email:'aman@example.org',mobile:'9876543210',source:'DMF100',campaign:'graphic_era1',batch_ids:[],extra_data:{attribution_medium:'DGG27'}};
  const before=structuredClone(original);
  const privateLead={...original,id:lead,user_id:lead,original_inbound_id:originalId};
  const writes=[];let task,batch;
  const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){},execute:async(sql,v)=>{
    if(sql.includes('FOR UPDATE'))return [[{data:sql.includes("collection='inbound_leads'")?original:privateLead}]];
    if(sql.includes('record_email ='))return [[]];
    if(v?.[0]==='inbound_routing_rules')return [[]];
    if(v?.[0]==='upload_batches'){batch=JSON.parse(v[2]);return [{affectedRows:1}];}
    if(sql.startsWith('INSERT INTO lms_lead_queue')){task=JSON.parse(v[1]);return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE lms_records')){writes.push({sql,v});return [{affectedRows:1}];}
    throw Error(sql);
  }};
  const db={getConnection:async()=>conn,execute:async()=>[[{data:{id:university,column_mapping:{}}}]]};
  const result=await queueSelectedLeads(db,{id:lead},{lead_ids:[lead],university_ids:[university]},null,{pronto:true});
  assert.equal(result.queued,1);assert.deepEqual(original,before);
  assert.equal(task.leadData.inbound_lead_id,originalId);assert.equal(task.leadData.leadCampaign,'graphic_era1');
  assert.equal(task.leadData.pronto_contact_id,lead);assert.equal(batch.file_name,'Pronto manual entry');
  const originalWrites=writes.filter(w=>w.sql.includes("collection='inbound_leads'"));
  assert.equal(originalWrites.length,1);assert.match(originalWrites[0].sql,/JSON_SET\(data,'\$\.batch_ids'/);
  assert.equal(originalWrites[0].v[1],originalId);assert.equal(JSON.parse(originalWrites[0].v[0]).length,1);
});

test('Pronto cannot queue another user’s private contact', async () => {
 const conn={beginTransaction:async()=>{},rollback:async()=>{},release(){},execute:async()=>[[{data:{id:lead,user_id:'someone-else'}}]]};
 const db={getConnection:async()=>conn,execute:async()=>[[{data:{id:university,column_mapping:{}}}]]};
 await assert.rejects(queueSelectedLeads(db,{id:lead},{lead_ids:[lead],university_ids:[university]},null,{pronto:true}),{status:403});
});
