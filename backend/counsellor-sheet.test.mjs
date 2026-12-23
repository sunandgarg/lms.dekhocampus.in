import test from 'node:test';
import assert from 'node:assert/strict';
import { counsellorSheet } from './counsellor-sheet.mjs';

const leadId = '11111111-1111-4111-8111-111111111111';
const user = { id: '22222222-2222-4222-8222-222222222222', role: 'user' };

test('normal users cannot assign leads or edit unassigned leads', async () => {
  const db = { execute: async (sql) => sql.includes("collection = 'inbound_leads'") ? [[{ id: leadId }]] : [[]] };
  await assert.rejects(counsellorSheet(db, user, { action: 'update', lead_id: leadId, changes: { assigned_to: user.id } }), { status: 403 });
  await assert.rejects(counsellorSheet(db, user, { action: 'update', lead_id: leadId, changes: { notes: 'Call tomorrow' } }), { status: 403 });
});

test('counsellor sheet includes only assigned rows with contact details', async () => {
  const queries = [];
  const db = { execute: async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*)')) return [[{ total: 1 }]];
    return [[{ id: leadId, lead_data: { name: 'Test', email: 'person@example.com', mobile: '9876543210', extra_data: { secret: 'hidden' } }, work_data: { assigned_to: user.id } }]];
  } };
  const result = await counsellorSheet(db, user);
  assert.match(queries[1].sql, /AS lead_data, w\.data AS work_data/);
  assert.match(queries[0].sql, /assigned_to/);
  assert.match(queries[1].sql, /ORDER BY l.created_at DESC,l.id DESC/);
  assert.equal(queries[0].params[0], user.id);
  assert.equal(result.rows[0].lead.email, 'person@example.com');
  assert.equal(result.rows[0].lead.extra_data, undefined);
});

test('admin sheet returns a populated row and counsellor choices for assignment', async () => {
  const db = { execute: async (sql) => {
    if (sql.includes('COUNT(*)')) return [[{ total: 1 }]];
    if (sql.includes('FROM lms_users')) return [[{ id: user.id, email: 'team@example.com', full_name: 'Team' }]];
    assert.match(sql, /AS lead_data, w\.data AS work_data/);
    return [[{ id: leadId, lead_data: { name: 'Test', email: 'person@example.com', mobile: '9876543210' },
      work_data: { assigned_to: user.id, status: 'Follow up', notes: 'Call tomorrow' } }]];
  } };
  const result = await counsellorSheet(db, { id: 'admin', role: 'admin' });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].lead.email, 'person@example.com');
  assert.equal(result.rows[0].work.status, 'Follow up');
  assert.equal(result.users[0].id, user.id);
});

test('bulk assignment only writes existing leads to a permitted counsellor', async () => {
  const writes = [];
  const connection = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      if (sql.includes("collection = 'inbound_leads'")) return [[{ id: leadId }]];
      writes.push({ sql, params });
      return [[]];
    },
  };
  const db = { execute: async () => [[{ id: user.id }]], getConnection: async () => connection };
  const result = await counsellorSheet(db, { id: 'admin', role: 'admin' }, { action: 'assign_many', lead_ids: [leadId], assigned_to: user.id });
  assert.equal(result.assigned, 1);
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].params[1]).assigned_to, user.id);
  await assert.rejects(counsellorSheet(db, user, { action: 'assign_many', lead_ids: [leadId], assigned_to: user.id }), { status: 403 });
});
