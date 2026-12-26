import test from 'node:test';
import assert from 'node:assert/strict';
import { canUpload, requireOwnedBatch, userRecords } from './access.mjs';

const user = { id: '303670cf-d907-4d52-afb7-876935cb2a3a', role: 'user' };

test('lead push access still limits batch controls to the owner', async () => {
  const db = { execute: async (_statement, values) => values[0] === 'user_permissions'
    ? [[{ data: { permission: 'lead-push.upload' } }]]
    : [[{ data: { id: 'batch', user_id: 'another-user' } }]] };
  assert.equal(await canUpload(db, user), true);
  await assert.rejects(requireOwnedBatch(db, user, 'batch'), /Access denied/);
  assert.equal((await requireOwnedBatch(db, { ...user, role: 'admin' }, 'batch')).id, 'batch');
});

test('team users can read All Leads and shared batch history', async () => {
  let bound, sql;
  const db = { execute: async (statement, values) => {
    if (values?.[0] === 'user_permissions') return [[]];
    sql = statement; bound = values; return [[{ data: { id: 'x', user_id: user.id } }]];
  } };
  const result = await userRecords(db, user, { table: 'leads', select: 'id, user_id' });
  assert.deepEqual(result.data, [{ id: 'x', user_id: user.id }]);
  assert.deepEqual(bound, ['leads', 1000, 0]);
  assert.match(sql, /deleted_at/);
  await userRecords(db, user, { table: 'inbound_leads', select: 'id' });
  assert.deepEqual(bound, ['inbound_leads', 1000, 0]);
  await userRecords(db, user, { table: 'upload_batches', select: 'id,file_name' });
  assert.deepEqual(bound, ['upload_batches', 1000, 0]);
});

test('shared batch history omits stored upload data and API configuration', async () => {
  const db = { execute: async () => [[{ data: { id: 'batch', user_id: 'another-user',
    api_config: { secretKey: 'private' }, csv_data: 'Jane,jane@example.com', file_name: 'leads.csv' } }]] };
  const { data } = await userRecords(db, user, { table: 'upload_batches', select: '*' });
  assert.deepEqual(data, [{ id: 'batch', user_id: 'another-user', file_name: 'leads.csv' }]);
});

test('team users cannot read partner credentials', async () => {
  const db = { execute: async () => [[{ data: { id: 'x', secret_key: 'private', auth_header_value: 'secret', custom_headers: { Key: 'secret' },
    api_url: 'https://partner.example/lead?token=private',
    column_mapping: { __static_AccessKey: 'private', __field_key: JSON.stringify({ fieldName: 'AccessKey', sourceType: 'static', staticValue: 'private' }) },
    default_values: { AccessKey: 'private', campus: 'Noida' }, field_options: { AccessKey: ['private'], state: ['Delhi'] } } }]] };
  const result = await userRecords(db, user, { table: 'universities', select: '*' });
  assert.equal(result.data[0].secret_key, '');
  assert.equal(result.data[0].auth_header_value, '');
  assert.equal(result.data[0].api_url, 'https://partner.example/lead');
  assert.deepEqual(result.data[0].custom_headers, {});
  assert.equal(result.data[0].column_mapping.__static_AccessKey, '');
  assert.equal(JSON.parse(result.data[0].column_mapping.__field_key).staticValue, '');
  assert.deepEqual(result.data[0].default_values, { campus: 'Noida' });
  assert.deepEqual(result.data[0].field_options, { state: ['Delhi'] });
});

test('normal lead push users can list newly added universities', async () => {
  const db = { execute: async (_statement, values) => values[0] === 'universities'
    ? [[{ data: { id: 'new-university', name: 'New University', created_at: '2026-12-16T12:00:00.000Z' } }]]
    : [[]] };
  const { data } = await userRecords(db, user, { table: 'universities', select: 'id,name,created_at' });
  assert.deepEqual(data, [{ id: 'new-university', name: 'New University', created_at: '2026-12-16T12:00:00.000Z' }]);
});

test('team users see incoming lead data without stored credential fields', async () => {
  const db = { execute: async () => [[{ data: { id: 'x', name: 'Sunand Garg', email: 'sunandgarg@gmail.com', mobile: '8700602524',
    extra_data: { city: 'Noida', original_name: 'Sunand_123 Garg', original_mobile: '+91 8700602524', access_token: 'private' } } }]] };
  const result = await userRecords(db, user, { table: 'inbound_leads', select: '*' });
  assert.equal(result.data[0].name, 'S***** G***');
  assert.equal(result.data[0].email, 's******g@gmail.com');
  assert.equal(result.data[0].mobile, '8***4');
  assert.match(result.data[0].contact_identity, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.data[0].extra_data, { city: 'Noida', original_name: 'S****** G***', original_mobile: '8***4' });
});

test('lead push users see only top-level name and email unmasked', async () => {
  const db = { execute: async (_statement, values) => values?.[0] === 'user_permissions'
    ? [[{ data: { permission: 'lead-push.upload' } }]]
    : [[{ data: { id: 'x', name: 'Sunand Garg', email: 'sunandgarg@gmail.com', mobile: '8700602524',
      extra_data: { original_name: 'Sunand_123 Garg', original_mobile: '8700602524', access_token: 'private' } } }]] };
  const { data } = await userRecords(db, user, { table: 'inbound_leads', select: '*' });
  assert.equal(data[0].name, 'Sunand Garg');
  assert.equal(data[0].email, 'sunandgarg@gmail.com');
  assert.equal(data[0].mobile, '8***4');
  assert.equal(data[0].extra_data.original_name, 'S****** G***');
  assert.equal(data[0].extra_data.original_mobile, '8***4');
  assert.equal(data[0].extra_data.access_token, undefined);
});

test('team users cannot read full contacts in their API logs', async () => {
  const db = { execute: async () => [[{ data: { email: 'sunandgarg@gmail.com', user_id: user.id,
    lead_data: { mobile: '8700602524' }, response: 'Saved 8700602524' } }]] };
  const { data } = await userRecords(db, user, { table: 'api_logs', select: '*' });
  assert.equal(data[0].email, 's******g@gmail.com');
  assert.equal(data[0].lead_data, null);
  assert.equal(data[0].response, 'Saved 8***4');
});

test('operations receive only a short partner error, never response JSON', async () => {
  const db = { execute: async () => [[{ data: { status: 'Fail', api_response: '{"status":"Fail","message":"State name did not matched."}' } }]] };
  const { data } = await userRecords(db, user, { table: 'leads', select: 'status,api_response' });
  assert.equal(data[0].api_response, 'State name did not matched.');
});

test('operations see a partner response without its stored JSON body', async () => {
  const db = { execute: async () => [[{ data: { response: '{"status":"Fail","message":"Invalid mobile 8700602524"}', lead_data: { mobile: '8700602524' } } }]] };
  const { data } = await userRecords(db, user, { table: 'api_logs', select: '*' });
  assert.equal(data[0].response, 'Invalid mobile 8***4');
  assert.equal(data[0].lead_data, null);
});

test('team users cannot edit university configuration', async () => {
  const db = { execute: async () => [[{ data: { permission: 'lead-push.upload' } }]] };
  await assert.rejects(userRecords(db, user, { table: 'universities', action: 'update', values: { status: 'disabled' } }), /Access denied/);
});

test('team users cannot delete records even with lead push permission', async () => {
  const db = { execute: async () => [[{ data: { permission: 'lead-push.upload' } }]] };
  await assert.rejects(userRecords(db, user, { table: 'upload_batches', action: 'delete',
    filters: [{ field: 'id', op: 'eq', value: 'd761817d-acba-4aad-bd2f-f173502996d7' }] }), /Access denied/);
});

test('admins cannot bypass the lead deletion audit through record actions', async () => {
  const admin = { id: '7c94e1dd-c102-48cc-894b-c72e147c6a53', role: 'admin' };
  const db = { execute: async () => { throw new Error('Database should not be called'); } };
  await assert.rejects(userRecords(db, admin, { table: 'inbound_leads', action: 'delete',
    filters: [{ field: 'id', op: 'eq', value: admin.id }] }), /Access denied/);
  await assert.rejects(userRecords(db, admin, { table: 'leads', action: 'update',
    values: { deleted_at: new Date().toISOString() } }), /Access denied/);
});

test('administrator uploads are owned by the signed-in administrator', async () => {
  const admin = { id: '7c94e1dd-c102-48cc-894b-c72e147c6a53', role: 'super_admin' };
  let saved;
  const db = { execute: async (sql, values) => {
    if (sql.startsWith('INSERT INTO lms_records')) saved = JSON.parse(values[2]);
    return [[]];
  } };
  await userRecords(db, admin, { table: 'upload_batches', action: 'insert',
    values: { university_id: 'd761817d-acba-4aad-bd2f-f173502996d7', status: 'uploading', total_leads: 1 } });
  assert.equal(saved.user_id, admin.id);
});

 test('Pronto users cannot read lead lists or history or change their permissions', async () => {
 const db = { execute: async () => [[{ data: { permission: 'crm.pronto', user_id: user.id } }]] };
 for (const table of ['leads', 'inbound_leads', 'upload_batches', 'universities']) await assert.rejects(userRecords(db, user, { table }), /Access denied/);
 await assert.rejects(userRecords(db, user, { table: 'user_permissions', action: 'insert', values: { permission: '*' } }), /Access denied/);
 });

test('explicit counsellor access expands a Pronto login to assigned-lead workspace only',async()=>{
  const {prontoOnly,canCounsel}=await import('./access.mjs');
  const permissions=(values)=>({execute:async()=>[values.map(permission=>({data:{permission}}))]});
  assert.equal(await prontoOnly(permissions(['crm.pronto']),user),true);
  assert.equal(await prontoOnly(permissions(['crm.pronto','crm.counsellor']),user),false);
  assert.equal(await canCounsel(permissions(['crm.pronto','crm.counsellor']),user),true);
  assert.equal(await canUpload(permissions(['crm.pronto','crm.counsellor']),user),false);
});

test('generic record writes cannot bypass cancellation confirmation or forge audit metadata', async () => {
  const db={execute:async()=>[[]]};
  for(const role of ['user','admin']) for(const values of [{status:'cancelled'},{is_cancelled:true},{is_cancelled:'true'},{cancelled_by:'someone'}, {cancellation_reason:'fake'}]) {
    await assert.rejects(userRecords(db,{...user,role},{table:'upload_batches',action:'update',values}), /Access denied/);
  }
});


test('normal users see cancellation actor and timestamp while student contacts remain masked', async () => {
  const row={id:'batch',user_id:'someone',cancelled_by_email:'operator@example.com',cancelled_at:'2026-12-26T12:00:00.000Z',cancellation_reason:'Wrong scheduled date',email:'student@example.com'};
  const db={execute:async()=>[[{data:row}]]};
  const result=await userRecords(db,user,{table:'upload_batches',select:'*'});
  assert.equal(result.data[0].cancelled_by_email,row.cancelled_by_email);
  assert.equal(result.data[0].cancelled_at,row.cancelled_at);
  assert.equal(result.data[0].cancellation_reason,row.cancellation_reason);
  assert.notEqual(result.data[0].email,row.email);
});
