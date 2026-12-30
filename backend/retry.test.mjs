import test from 'node:test';
import assert from 'node:assert/strict';
import { linkRetryBatch, locationCorrectionUniversities, runLocationRetries, fetchRetryScanPage, cleanRejectedName, failureCorrectionForLead, refreshedRetryApiConfig, retryApiConfig, retryInboundDelivery, retryLeads, retryContactKey, retryableStatus } from './retry.mjs';

test('only a specific alphabet rejection cleans a recoverable name', () => {
  assert.equal(cleanRejectedName('Aman_123 K.', '{"status":"Fail","message":"name must contain alphabets."}'), 'Aman K');
  assert.equal(cleanRejectedName('123-45', 'name must contain alphabets.'), 'Student');
  assert.equal(cleanRejectedName('Aman Kumar', 'name must contain alphabets.'), '');
  assert.equal(cleanRejectedName('Aman_123', 'Invalid mobile'), '');
});

test('force retry includes exhausted failures but never accepted, duplicate, or pending leads', () => {
  assert.equal(retryableStatus('Fail', 3), true);
  assert.equal(retryableStatus('Fail', 30), true);
  assert.equal(retryableStatus('Fail', 3, false, 3), false);
  assert.equal(retryableStatus('Fail', 3, true), true);
  assert.equal(retryableStatus('Needs_Review', 3, true), true);
  for (const status of ['Success', 'Duplicate', 'Pending', 'Retrying', 'Retried']) {
    assert.equal(retryableStatus(status, 0, true), false);
  }
});

test('default retry skips an earlier failure after the same contact was accepted', async () => {
  const id = '303670cf-d907-4d52-afb7-876935cb2a3a';
  const university = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const db = { execute: async (sql, values) => {
    if (values[0] === 'leads') return [[{ data: { id, university_id: university,
      email: 'student@example.com', mobile: '+91 9876543210', status: 'Fail', retry_count: 99 } }]];
    if (sql.includes('record_email = ?')) return [[{ data: { mobile: '9876543210', status: 'Success' } }]];
    throw new Error('A retry batch must not be created');
  } };
  const result = await retryLeads({ db, leadIds: [id], userId: id });
  assert.equal(result.retried, 0);
  assert.equal(result.results[0].skipped, true);
});

const batchId = '5fcce38a-97ba-4f97-a457-d8ab5fd73173';
const inboundId = '303670cf-d907-4d52-afb7-876935cb2a3a';

test('university retry requires a failed lead linked to that incoming submission', async () => {
  await assert.rejects(retryInboundDelivery({ db: {}, batchId: 'bad' }), (error) => error.status === 400);
  const db = { execute: async (_sql, values) => {
    if (values[0] === 'leads') return [[{ data: { id: inboundId, batch_id: batchId,
      status: 'Fail', extra_data: { inbound_lead_id: inboundId } } }]];
    return [[{ data: { id: inboundId, batch_ids: [] } }]];
  } };
  await assert.rejects(retryInboundDelivery({ db, batchId }), (error) => error.status === 404);
});

test('repeat retry keeps the original destination field mapping', async () => {
  const parent = { id: inboundId, batch_id: batchId, extra_data: { lead_index: 0 } };
  const retry = { batch_id: 'd761817d-acba-4aad-bd2f-f173502996d7', extra_data: { retry_of: inboundId } };
  const mapping = { columnMapping: { mobile: 'CandidateMobile' } };
  const db = { execute: async (sql, values) => {
    if (sql.startsWith('SELECT task')) return [values[0] === batchId ? [{ task: { apiConfig: mapping } }] : []];
    return [[{ data: parent }]];
  } };
  assert.deepEqual(await retryApiConfig(db, retry), mapping);
});

test('incoming retry uses the current university routing correction', async () => {
  const universityId = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const db = { execute: async (_sql, values) => {
    if (values[0] === 'universities') return [[{ data: { id: universityId, column_mapping: {
      __field_source: JSON.stringify({ fieldName: 'source', sourceType: 'lead_data', sourceKey: 'source' }),
    } } }]];
    if (values[0] === 'inbound_routing_rules') return [[{ data: { status: 'Active', priority: 1,
      conditions: [], destination_ids: [universityId], field_overrides: { [universityId]: {
        fixed: [{ targetField: 'source', value: 'dekhocampus' }],
        retry: [{ targetField: 'source', value: 'retry-source' }],
      } },
    } }]];
    return [[]];
  } };
  const original = { columnMapping: { __field_source: JSON.stringify({ fieldName: 'source', sourceType: 'lead_data', sourceKey: 'source' }) } };
  const updated = await refreshedRetryApiConfig(db, { university_id: universityId, extra_data: { inbound_lead_id: inboundId } },
    { source: 'Facebook Lead Ads' }, original);
  assert.equal(JSON.parse(updated.columnMapping.__field_source).staticValue, 'retry-source');
  assert.equal(updated.apiType, undefined);
});

test('retry applies a state alias from a source-matched automation rule', async () => {
  const universityId = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const columnMapping = { __field_state: JSON.stringify({ fieldName: 'field_state', sourceType: 'lead_data', sourceKey: 'state' }) };
  const db = { execute: async (_sql, values) => {
    if (values[0] === 'universities') return [[{ data: { id: universityId, column_mapping: columnMapping } }]];
    if (values[0] === 'inbound_routing_rules') return [[{ data: { status: 'Active', priority: 1,
      conditions: [{ field: 'source', operator: 'is', value: 'Facebook Lead Ads' }], destination_ids: [universityId],
      field_overrides: { [universityId]: { transforms: [
        { sourceField: 'state', equals: 'DL', targetField: 'field_state', value: 'Delhi' },
      ] } },
    } }]];
    return [[]];
  } };
  const original = { columnMapping };
  const updated = await refreshedRetryApiConfig(db,
    { university_id: universityId, extra_data: { inbound_lead_id: inboundId } },
    { state: 'dl', leadSource: 'Facebook Lead Ads' }, original);
  assert.equal(JSON.parse(updated.columnMapping.__field_state).staticValue, 'Delhi');
  assert.equal(JSON.parse(columnMapping.__field_state).sourceKey, 'state');
});

test('response-matched retry chooses one correction scenario and skips uncertain results', async () => {
  const universityId = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const rule = { id: inboundId, conditions: [{ field: 'source', operator: 'is', value: 'Facebook Lead Ads' }],
    destination_ids: [universityId], field_overrides: { [universityId]: { failureRetries: [
      { responseContains: 'Invalid state', sourceField: 'state', incomingEquals: 'DL', targetField: 'field_state', value: 'Delhi' },
      { responseContains: 'Invalid city', sourceField: 'city', incomingEquals: '', targetField: 'field_city', value: 'New Delhi' },
    ] } } };
  const lead = { university_id: universityId, state: 'DL', city: 'N D', lead_source: 'Facebook Lead Ads',
    api_response: 'Invalid state supplied', extra_data: { inbound_lead_id: inboundId } };
  const stateCorrection = failureCorrectionForLead([rule], lead);
  assert.equal(stateCorrection.rows.length, 1);
  assert.equal(stateCorrection.rows[0].targetField, 'field_state');
  const cityCorrection = failureCorrectionForLead([rule], { ...lead, api_response: 'Invalid city supplied' });
  assert.equal(cityCorrection.rows[0].targetField, 'field_city');
  assert.notEqual(stateCorrection.signature, cityCorrection.signature);
  assert.equal(failureCorrectionForLead([rule], { ...lead, api_response: 'Request timed out' }), null);
  assert.equal(failureCorrectionForLead([rule], { ...lead, extra_data: {} }), null);
});

test('automatic retry sends the correction selected by the partner rejection', async () => {
  const universityId = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const columnMapping = { __field_state: JSON.stringify({ fieldName: 'field_state', sourceType: 'lead_data', sourceKey: 'state' }) };
  const db = { execute: async (_sql, values) => {
    if (values[0] === 'universities') return [[{ data: { id: universityId, column_mapping: columnMapping } }]];
    if (values[0] === 'inbound_routing_rules') return [[{ data: { status: 'Active', priority: 1, conditions: [],
      destination_ids: [universityId], field_overrides: { [universityId]: { failureRetries: [
        { responseContains: 'Invalid state', sourceField: 'state', incomingEquals: 'DL', targetField: 'field_state', value: 'Delhi' },
      ] } },
    } }]];
    return [[]];
  } };
  const updated = await refreshedRetryApiConfig(db,
    { university_id: universityId, api_response: 'Invalid state supplied', extra_data: { inbound_lead_id: inboundId } },
    { state: 'DL' }, { columnMapping });
  assert.equal(JSON.parse(updated.columnMapping.__field_state).staticValue, 'Delhi');
});

test('response-specific correction takes precedence over a general matching rule', async () => {
  const universityId = '53a88ee5-4230-4d12-b536-22a383c45df9';
  const columnMapping = { __field_city: JSON.stringify({ fieldName: 'field_city', sourceType: 'lead_data', sourceKey: 'city' }) };
  const db = { execute: async (_sql, values) => {
    if (values[0] === 'universities') return [[{ data: { id: universityId, column_mapping: columnMapping } }]];
    if (values[0] === 'inbound_routing_rules') return [[
      { data: { status: 'Active', priority: 1, conditions: [], destination_ids: [universityId],
        field_overrides: { [universityId]: { defaults: [{ targetField: 'field_city', value: 'Mumbai' }] } } } },
      { data: { status: 'Active', priority: 2, conditions: [], destination_ids: [universityId],
        field_overrides: { [universityId]: { failureRetries: [
          { responseContains: 'Invalid city', sourceField: 'city', incomingEquals: 'N D', targetField: 'field_city', value: 'New Delhi' },
        ] } } } },
    ]];
    return [[]];
  } };
  const updated = await refreshedRetryApiConfig(db,
    { university_id: universityId, api_response: 'Invalid city supplied', extra_data: { inbound_lead_id: inboundId } },
    { city: 'N D' }, { columnMapping });
  assert.equal(JSON.parse(updated.columnMapping.__field_city).staticValue, 'New Delhi');
});

test('accepted different contact in a shared batch does not skip the failed student',async()=>{
 const id='303670cf-d907-4d52-afb7-876935cb2a3a', uni='53a88ee5-4230-4d12-b536-22a383c45df9';
 const db={execute:async(sql,values)=>{
  if(sql.startsWith('INSERT'))throw new Error('Reached new retry batch without sending');
  if(values[0]==='leads')return [[{data:{id,batch_id:batchId,university_id:uni,email:'failed@example.org',mobile:'9876543210',status:'Fail',extra_data:{inbound_lead_id:inboundId}}}]];
  if(values[0]==='inbound_leads')return [[{data:{id:inboundId,batch_ids:[batchId]}}]];
  if(sql.includes('record_batch_id IN'))return [[{data:{email:'other@example.org',mobile:'9876543211',status:'Success'}}]];
  if(sql.includes('record_email ='))return [[]];
  throw new Error(sql);
 }};
 await assert.rejects(retryLeads({db,leadIds:[id],userId:id}),/Reached new retry batch without sending/);
});


test('explicit manual recheck reaches a new batch without using historical acceptance as a skip', async () => {
 const id='303670cf-d907-4d52-afb7-876935cb2a3a';let reached=false;
 const db={execute:async(sql,values)=>{
  if(sql.startsWith('SELECT')&&values[0]==='leads')return [[{data:{id,university_id:id,email:'student@example.com',mobile:'9876543210',status:'Fail'}}]];
  if(sql.startsWith('INSERT')){reached=true;throw new Error('STOP_BEFORE_DELIVERY');}
  throw new Error('Unexpected history guard: '+sql);
 }};
 await assert.rejects(retryLeads({db,leadIds:[id],userId:id,recheck:true}),/STOP_BEFORE_DELIVERY/);
 assert.equal(reached,true);
});
test('retry contact identity normalizes email and phone but keeps destinations separate',()=>{
 const lead={id:'a',university_id:'amity',email:'Student@example.com',mobile:'+91 9876543210'};
 assert.equal(retryContactKey(lead),retryContactKey({...lead,id:'b',email:' student@example.com ',mobile:'9876543210'}));
 assert.notEqual(retryContactKey(lead),retryContactKey({...lead,university_id:'lpu'}));
});


test('automatic retry scan uses lookahead without counting historical failures', async () => {
  for (const size of [0, 199, 200, 201]) {
    const calls=[];
    const db={execute:async(sql,params)=>{calls.push({sql,params});return [Array.from({length:size},(_,i)=>({data:{id:String(i)}}))];}};
    const page=await fetchRetryScanPage(db,400);
    assert.equal(calls.length,1);
    assert.doesNotMatch(calls[0].sql,/COUNT\(/i);
    assert.deepEqual(calls[0].params.slice(-2),[201,400]);
    assert.equal(page.failed.length,Math.min(size,200));
    assert.equal(page.nextOffset,size>200?600:0);
    if(size)assert.equal(page.failed[0].id,'0');
  }
});


test('location correction scan only includes destinations with possible correction rules',()=>{
 const rules=[{destination_ids:['a','b','c','d'],field_overrides:{a:{failureRetries:[{responseContains:'custom state error'}]},b:{transforms:[{sourceField:'city',equals:'',value:'Delhi'}]},c:{transforms:[{sourceField:'state',equals:'Punjab',value:'Delhi'}]},d:{transforms:[{sourceField:'city',equals:'',value:''}]}}}];
 assert.deepEqual(locationCorrectionUniversities(rules),['a','b']);
 assert.deepEqual(locationCorrectionUniversities([{destination_ids:['a']}]),[]);
});
test('location scan does not read historical failures when no correction is configured',async()=>{
 const calls=[];const db={execute:async(sql,args)=>{calls.push({sql,args});return [[{data:{destination_ids:['a'],field_overrides:{}}}]];}};
 await runLocationRetries({db});
 assert.equal(calls.length,1);assert.equal(calls[0].args[0],'inbound_routing_rules');
});
test('location scan restricts SQL to configured destinations with bound parameters',async()=>{
 const calls=[];const db={execute:async(sql,args)=>{calls.push({sql,args});return args[0]==='inbound_routing_rules'?[[{data:{destination_ids:['u1','u2'],field_overrides:{u1:{failureRetries:[{}]}}}}]]:[[]];}};
 await runLocationRetries({db});assert.equal(calls.length,2);
 assert.match(calls[1].sql,/FORCE INDEX \(records_inbound\)/);
 assert.match(calls[1].sql,/record_university_id IN \(\?\)/);
 assert.deepEqual(calls[1].args,['u1']);
});


test('older persisted deliveries can link a retry without requiring the old batch in the inbox list', async () => {
  const db = {execute: async (sql, values) => {
    assert.doesNotMatch(sql, /JSON_CONTAINS/);
    assert.match(sql, /deleted_at/);
    assert.match(sql, /is_test_lead/);
    assert.deepEqual(values, ['new-retry', 'incoming']);
    return [{affectedRows:1}];
  }};
  await linkRetryBatch(db,'incoming','new-retry');
});
test('deleted, testing or missing incoming lead returns a clear conflict before sending', async () => {
  await assert.rejects(linkRetryBatch({execute:async()=>[{affectedRows:0}]},'gone','retry'),
    error=>error.status===409 && /no longer available/.test(error.message));
});


test('explicit recheck permits completed outcomes repeatedly but automatic retry never does',()=>{
 for(const status of ['Success','Duplicate','Retried']) {
  assert.equal(retryableStatus(status,999,false,Infinity,true),true);
  assert.equal(retryableStatus(status,999),false);
 }
 for(const status of ['Retrying','Processing','Pending'])assert.equal(retryableStatus(status,0,true,Infinity,true),false);
});
test('missing incoming lead is reported as skipped before a batch or send, not a fatal error',async()=>{
 const id='303670cf-d907-4d52-afb7-876935cb2a3a';
 const db={execute:async(sql,values)=>{
  assert.ok(sql.startsWith('SELECT'));
  if(values[0]==='leads')return [[{data:{id,status:'Fail',extra_data:{inbound_lead_id:inboundId}}}]];
  return [[]];
 }};
 const result=await retryLeads({db,leadIds:[id],userId:id,recheck:true});
 assert.equal(result.retried,0);assert.equal(result.skipped,1);assert.match(result.results[0].reason,/unavailable/);
});

test('a previously queued retry cannot be duplicated while pending',async()=>{
 const id='303670cf-d907-4d52-afb7-876935cb2a3a';
 const db={execute:async(sql,values)=>{
  assert.ok(sql.startsWith('SELECT'));
  if(values[0]==='leads')return [[{data:{id,status:'Retried',extra_data:{retry_pending_batch_id:'queued'}}}]];
  if(values[0]==='upload_batches')return [[{data:{status:'processing'}}]];
  throw new Error('Unexpected query');
 }};
 const result=await retryLeads({db,leadIds:[id],userId:id,recheck:true});
 assert.equal(result.skipped,1);assert.match(result.results[0].reason,/already pending/);
});
