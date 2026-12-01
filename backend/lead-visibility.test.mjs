import test from 'node:test';
import assert from 'node:assert/strict';
import { hideLeads, prepareLeadDeletion } from './lead-visibility.mjs';

const leadId = '303670cf-d907-4d52-afb7-876935cb2a3a';
const batchId = 'd761817d-acba-4aad-bd2f-f173502996d7';
const admin = { id: '7c94e1dd-c102-48cc-894b-c72e147c6a53', role: 'admin' };

test('normal users and direct requests cannot delete leads', async () => {
  assert.throws(() => prepareLeadDeletion({ id: leadId, role: 'user' }, [leadId]), (error) => error.status === 403);
  await assert.rejects(hideLeads({}, admin, [leadId], { reason: 'long enough reason', confirmation: 'DELETE 1' }),
    (error) => error.status === 403);
});

test('active inbound deliveries block deletion', async () => {
  const { token } = prepareLeadDeletion(admin, [leadId]);
  const connection = { beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.startsWith('SELECT id, data')
      ? [[{ id: leadId, collection: 'inbound_leads', data: { batch_ids: [batchId] } }]] : [[{ id: batchId }]] };
  await assert.rejects(hideLeads({ getConnection: async () => connection }, admin, [leadId],
    { token, reason: 'Wrong lead captured', confirmation: 'DELETE 1' }), (error) => error.status === 409);
});

test('confirmed deletion records a private audit snapshot in the same transaction', async () => {
  const { token } = prepareLeadDeletion(admin, [leadId]);
  const calls = [];
  const connection = { beginTransaction: async () => {}, commit: async () => { calls.push('committed'); },
    rollback: async () => {}, release: () => {}, execute: async (sql, values) => {
      calls.push({ sql, values });
      if (sql.startsWith('SELECT id, data')) return [[{ id: leadId, collection: 'inbound_leads', data: { batch_ids: [], name: 'Student' } }]];
      return [{ affectedRows: 1 }];
    } };
  const result = await hideLeads({ getConnection: async () => connection }, admin, [leadId],
    { token, reason: 'Test lead entered by mistake', confirmation: 'DELETE 1', ip: '127.0.0.1' });
  assert.equal(result.deleted, 1);
  assert.match(calls.find((call) => call.sql?.includes('lms_lead_deletion_audit')).values[8], /Student/);
  assert.equal(calls.at(-1), 'committed');
  assert.equal(calls.find((call) => call.sql?.startsWith('UPDATE lms_records')).values[1], admin.id);
});
