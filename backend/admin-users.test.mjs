import test from 'node:test';
import assert from 'node:assert/strict';
import { manageUsers } from './admin-users.mjs';

test('ordinary admins cannot grant super admin access', async () => {
  await assert.rejects(manageUsers({}, { action: 'create_user', role: 'super_admin',
    email: 'new@example.com', password: 'long-secure-password' }, { id: 'admin', role: 'admin' }),
  (error) => error.status === 403);
});

test('creating a counsellor creates login, permission, and linked team record together', async () => {
  const writes = [];
  const connection = {
    beginTransaction: async () => {}, commit: async () => { writes.push(['COMMIT']); }, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => { writes.push([sql, params]); return [[]]; },
  };
  const db = { execute: async () => [[]], getConnection: async () => connection };
  const result = await manageUsers(db, { action: 'create_counsellor', email: 'counsellor@example.com', full_name: 'Counsellor One', password: 'long-secure-password' }, { id: 'admin', role: 'admin' });
  assert.equal(result.created, true);
  assert.ok(writes.some(([sql, params]) => sql.includes('lms_users') && params.includes('counsellor@example.com')));
  assert.ok(writes.some(([sql, params]) => sql.includes('lms_records') && params?.some?.((value) => String(value).includes('crm.counsellor'))));
  assert.ok(writes.some(([sql, params]) => sql.includes('lms_records') && params?.some?.((value) => String(value).includes('counselor'))));
  assert.equal(writes.at(-1)[0], 'COMMIT');
});
