import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPayload, categorizeResponse } from './lead-payload.mjs';
import { processLead, processLeadBatch, incrementBatch } from './lead-processor.mjs';

const universityId = 'd761817d-acba-4aad-bd2f-f173502996d7';
const batchId = '5fcce38a-97ba-4f97-a457-d8ab5fd73173';
const userId = '303670cf-d907-4d52-afb7-876935cb2a3a';

test('partner mappings retain Meritto fields and auth values', () => {
  const { payload } = buildPayload(
    { name: 'Alice', email: 'alice@example.com', mobile: '9999999999', course: 'MBA' },
    { apiUrl: 'https://partner.example.com/leads', apiType: 'meritto', columnMapping: {},
      source: 'dc', medium: 'web', campaign: 'fall', collegeId: 'college-1', secretKey: 'secret' },
  );
  assert.equal(payload.college_id, 'college-1');
  assert.equal(payload.secret_key, 'secret');
  assert.equal(payload.course, 'MBA');
});

test('a partner secret cannot be mapped into an ordinary lead field', () => {
  const lead = { name: 'Aman Sharma', email: 'aman@example.org', mobile: '9876503214' };
  const field = (fieldName) => JSON.stringify({ fieldName, sourceType: 'dynamic', dynamicType: 'secret_key' });
  assert.throws(() => buildPayload(lead, {
    apiType: 'generic', secretKey: 'private-credential', columnMapping: { __field_institute: field('mx_Select_Institute') },
  }), (error) => error.status === 400 && /cannot be mapped/.test(error.message));
  assert.equal(buildPayload(lead, {
    apiType: 'generic', secretKey: 'private-credential', columnMapping: { __field_secret: field('secret_key') },
  }).payload.secret_key, 'private-credential');
});

test('partner payloads send ten mobile digits while the source lead remains original', () => {
  const lead = { name: 'Alice', email: 'alice@example.com', mobile: '+91 98765 03214' };
  const base = { apiUrl: 'https://partner.example.com/leads', columnMapping: {} };
  assert.equal(buildPayload(lead, { ...base, apiType: 'generic' }).payload.mobile, '9876503214');
  assert.equal(buildPayload(lead, { ...base, apiType: 'upgrad' }).payload.phone.number, '9876503214');
  assert.deepEqual(buildPayload({ ...lead, mobile: '+1 9876503214' }, { ...base, apiType: 'upgrad' }).payload.phone,
    { number: '9876503214', code: '+1' });
  assert.equal(buildPayload({ ...lead, cell: '09876503214' }, {
    ...base, apiType: 'generic', columnMapping: { cell: 'CandidateMobile' },
  }).payload.CandidateMobile, '9876503214');
  assert.equal(buildPayload({ ...lead, mobile: '' }, {
    ...base, apiType: 'generic', columnMapping: { __static_CandidateMobile: '+91 98765 03214' },
  }).payload.CandidateMobile, '9876503214');
  assert.equal(lead.mobile, '+91 98765 03214');
  assert.throws(() => buildPayload({ ...lead, mobile: '12345' }, { ...base, apiType: 'generic' }), /need at least 10 digits/);
});

test('university defaults cannot assign one email to multiple CSV leads', () => {
  const config = { apiType: 'generic', columnMapping: { __fixed_email: 'shared@example.org' },
    universityDefaults: { email: 'shared@example.org' } };
  const withoutEmail = buildPayload({ name: 'Student One', mobile: '9876503214' }, config).payload;
  assert.equal(withoutEmail.email, undefined);
  const withEmail = buildPayload({ name: 'Student Two', mobile: '9876503215', email: 'aman@example.org' }, config).payload;
  assert.equal(withEmail.email, 'aman@example.org');
});

test('a manually added CSV API field is included alongside saved payload fields', () => {
  const lead = { name: 'Student One', email: 'aman@example.org', mobile: '9876503214', mx_New_Field: 'New value' };
  const payload = buildPayload(lead, { apiType: 'generic',
    columnMapping: { __field_name: JSON.stringify({ fieldName: 'FirstName', sourceType: 'lead_data', sourceKey: 'name' }) },
    customColumnMapping: { mx_New_Field: 'mx_New_Field' },
  }).payload;
  assert.equal(payload.FirstName, 'Student One');
  assert.equal(payload.mx_New_Field, 'New value');
});

test('partner response classification preserves duplicate and success signals', () => {
  assert.equal(categorizeResponse(409, '{"message":"already exists"}', false), 'Duplicate');
  assert.equal(categorizeResponse(200, '{"success":true}', true), 'Success');
  assert.equal(categorizeResponse(200, '{"success":false}', true), 'Fail');
});

test('a partner 5-second throttle archives the attempt and preserves the lead for retry', async (t) => {
  const batch = { status: 'processing', total_leads: 1, processed_count: 0 };
  const university = { api_url: 'https://partner.example.com/leads', api_type: 'generic', column_mapping: {},
    daily_pushed_count: 0, daily_count_reset_at: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()) };
  const writes = [];
  const execute = async (sql, params) => {
    if (sql.startsWith('SELECT')) return [[{ data: params?.[0] === 'upload_batches' ? batch : university }]];
    if (sql.startsWith('UPDATE lms_records')) Object.assign(university, JSON.parse(params[0]));
    writes.push(sql);
    return [[]];
  };
  const db = { execute, getConnection: async () => ({ execute, beginTransaction: async () => {},
    commit: async () => {}, rollback: async () => {}, release: () => {} }) };
  t.mock.method(globalThis, 'fetch', async () => new Response('{"message":"Rate limit: 15 in 5 sec"}', { status: 429 }));
  const archives = [];
  const result = await processLead({ db, s3: { send: async (command) => { archives.push(command.input); } },
    bucket: 'test-bucket', userId, task: { universityId, batchId, leadIndex: 0,
      leadData: { name: 'Aman Sharma', email: 'aman@example.org', mobile: '9876503214' } } });
  assert.equal(result.status, 'Rate_Limited');
  assert.equal(result.retryAfterMs, 6_000);
  assert.equal(university.daily_pushed_count, 0);
  assert.equal(batch.processed_count, 0);
  assert.ok(writes.some((sql) => sql.includes('INSERT INTO lms_transactions')));
  assert.ok(!writes.some((sql) => sql.includes('INSERT INTO lms_records')));
  assert.equal(archives.length, 2);
});

test('the university 5-second cap defers the same lead without calling the partner', async (t) => {
  const batch = { status: 'processing', total_leads: 1, processed_count: 0 };
  const university = { api_url: 'https://partner.example.com/leads', api_type: 'generic', column_mapping: {},
    leads_per_5_seconds: 2, recent_push_at_ms: [Date.now() - 1_000, Date.now() - 500], daily_pushed_count: 2 };
  const writes = [];
  const execute = async (sql, params) => {
    if (sql.startsWith('SELECT')) return [[{ data: params?.[0] === 'upload_batches' ? batch : university }]];
    writes.push(sql);
    return [[]];
  };
  const db = { execute, getConnection: async () => ({ execute, beginTransaction: async () => {},
    commit: async () => {}, rollback: async () => {}, release: () => {} }) };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Partner must wait'); });
  const result = await processLead({ db, s3: { send: async () => {} }, bucket: 'test-bucket', userId,
    task: { universityId, batchId, leadData: { name: 'Aman Sharma', email: 'aman@example.org', mobile: '9876503214' } } });
  assert.equal(result.status, 'Rate_Limited');
  assert.ok(result.retryAfterMs >= 1_000);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(university.daily_pushed_count, 2);
  assert.equal(batch.processed_count, 0);
  assert.ok(!writes.some((sql) => sql.includes('INSERT INTO lms_records')));
});

test('saved minute pacing defers another batch without consuming quota or contacting partner', async (t) => {
  const batch = { status: 'processing', total_leads: 1, processed_count: 0 };
  const university = { api_url: 'https://partner.example.com/leads', api_type: 'generic', column_mapping: {},
    leads_per_minute: 1, leads_per_5_seconds: 100, last_push_at_ms: Date.now(), daily_pushed_count: 2 };
  const execute = async (sql, params) => sql.startsWith('SELECT')
    ? [[{ data: params?.[0] === 'upload_batches' ? batch : university }]] : [[]];
  const db = { execute, getConnection: async () => ({ execute, beginTransaction: async () => {},
    commit: async () => {}, rollback: async () => {}, release: () => {} }) };
  const partner = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Must not send'); });
  const result = await processLead({db, s3: {send: async () => {}}, bucket: 'test', userId,
    task: {universityId,batchId,leadData:{name:'Aman Sharma',email:'aman@example.org',mobile:'9876503214'}}});
  assert.equal(result.status,'Rate_Limited');
  assert.ok(result.retryAfterMs > 59000);
  assert.equal(partner.mock.callCount(),0);
  assert.equal(university.daily_pushed_count,2);
  assert.equal(batch.processed_count,0);
});

test('a failed S3 request archive prevents partner delivery', async () => {
  const university = { id: universityId, api_url: 'https://partner.example.com/leads', api_type: 'generic', column_mapping: {} };
  const calls = [];
  const connection = {
    beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    execute: async () => [[]],
  };
  const db = {
    execute: async (sql, values) => {
      calls.push(sql);
      if (sql.includes('SELECT data FROM lms_records') && values?.[0] === 'universities') return [[{ data: university }]];
      return [[]];
    },
    getConnection: async () => connection,
  };
  const originalFetch = globalThis.fetch;
  let partnerCalled = false;
  globalThis.fetch = async () => { partnerCalled = true; throw new Error('Should not send'); };
  try {
    await assert.rejects(processLead({ db, s3: { send: async () => { throw new Error('S3 unavailable'); } },
      bucket: 'test-bucket', userId,
      task: { universityId, batchId, leadData: { name: 'Alice', email: 'alice@example.com', mobile: '9999999999' } },
    }), (error) => error.archiveFailed === 'request' && error.status === 503);
    assert.equal(partnerCalled, false);
    assert.ok(!calls.some((sql) => sql.includes('INSERT INTO lms_transactions')));
  } finally { globalThis.fetch = originalFetch; }
});

test('a queued lead without a batch owner cannot reach the partner', async () => {
  await assert.rejects(processLead({ db: {}, s3: {}, bucket: 'test-bucket',
    task: { universityId, batchId, leadData: { name: 'Alice' } },
  }), (error) => error.status === 409 && /owner is missing/.test(error.message));
});

test('invalid contact rows are archived as failures and the next valid row is sent', async (t) => {
  const batch = { execution_mode: 'browser', status: 'processing', total_leads: 3 };
  const university = { api_url: 'https://partner.example.com/leads', api_type: 'generic', column_mapping: {} };
  const saved = [];
  const execute = async (sql, params) => {
    if (sql.startsWith('SELECT')) return [[{ data: params?.[0] === 'upload_batches' ? batch : university }]];
    if (sql.includes('INSERT INTO lms_records') && params?.[0] === 'leads') saved.push(JSON.parse(params[2]));
    return [[]];
  };
  const db = { execute, getConnection: async () => ({
    execute, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
  }) };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response('{"success":false}', { status: 200 }));
  const task = { universityId, batchId };
  const contact = { name: 'Aman_123 Sharma!', email: 'aman@example.org', mobile: '9876503214' };
  const archives = [];
  const { results } = await processLeadBatch({ db, s3: { send: async (command) => { archives.push(command.input); } },
    bucket: 'test-bucket', userId, tasks: [
      { ...task, leadIndex: 0, leadData: { ...contact, mobile: '987650321' } },
      { ...task, leadIndex: 1, leadData: { ...contact, email: 'invalid-address' } },
      { ...task, leadIndex: 2, leadData: contact },
    ] });
  assert.match(results[0].response, /Row validation: Invalid mobile/);
  assert.match(results[1].response, /Row validation: Invalid email/);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(JSON.parse(fetchMock.mock.calls[0].arguments[1].body).name, 'Aman Sharma');
  assert.equal(university.daily_pushed_count, 1);
  assert.deepEqual(saved.map((row) => row.status), ['Fail', 'Fail', 'Fail']);
  assert.equal(batch.status, 'completed');
  assert.ok(archives.filter(({ Key }) => Key.endsWith('/response.csv')).every(({ Body }) => Body.includes('Fail')));
  assert.equal(archives.filter(({ Key }) => Key.endsWith('/response.csv')).length, 3);
});

test('browser delivery counts results and pauses after 25 consecutive failures or duplicates', async () => {
  const batch = { execution_mode: 'browser', status: 'processing', total_leads: 30, processed_count: 0 };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  const db = { getConnection: async () => connection };
  for (let index = 0; index < 24; index++) assert.equal((await incrementBatch(db, batchId, index % 2 ? 'Duplicate' : 'Fail')).safetyPaused, false);
  assert.equal(batch.status, 'processing');
  assert.equal((await incrementBatch(db, batchId, 'Duplicate')).safetyPaused, true);
  assert.equal(batch.status, 'paused');
  assert.equal(batch.processed_count, 25);
});

test('browser delivery follows the selected university pause setting', async () => {
  const batch = { university_id: 'university-1', execution_mode: 'browser', status: 'processing', total_leads: 40, processed_count: 0 };
  const university = { pause_on_consecutive_errors: false };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => sql.startsWith('SELECT') ? [[{ data: params[0] === 'universities' ? university : batch }]] : [[]] };
  const db = { getConnection: async () => connection };
  for (let index = 0; index < 30; index++) assert.equal((await incrementBatch(db, batchId, 'Duplicate')).safetyPaused, false);
  assert.equal(batch.status, 'processing');
  assert.equal(batch.processed_count, 30);
});

test('test lead is recorded as excluded without contacting a university or writing export CSV', async t => {
  const batch={status:'processing',total_leads:1,processed_count:0};
  const university={api_url:'https://partner.example.com/leads',api_type:'generic',column_mapping:{}};
  const execute=async(sql,params)=> sql.startsWith('SELECT') ? [[{data:params?.[0]==='upload_batches'?batch:university}]] : [[]];
  const db={execute,getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}})};
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('No outbound call permitted');});
  const archives=[];
  for(const contact of [{name:'Aman',email:'aman@gmail.com',mobile:'9876543210'},{name:'Aman',email:'aman@gmail.com',mobile:'1234567890'},{name:'Dummy',email:'dummy@test.com',mobile:'9876503214'},{name:'Aman',email:'aman@gmail.com',mobile:'9999991231'},{name:'Aman',email:'guest123@gmail.com',mobile:'9876503214'}]) {
  const result=await processLead({db,s3:{send:async command=>{archives.push(command.input);}},bucket:'test-bucket',userId,
    task:{universityId,batchId:'5fcce38a-97ba-4f97-a457-d8ab5fd73174',leadIndex:0,leadData:contact}});
  assert.equal(fetchMock.mock.callCount(),0);
  assert.match(result.response,/Test lead/);
  assert.ok(archives.every(item=>!item.Key.endsWith('.csv')));
  }
});
