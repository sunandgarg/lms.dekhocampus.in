import test from 'node:test';
import assert from 'node:assert/strict';
import { historyTransaction } from './history-details.mjs';

test('history shows final outbound data to admins and masks it for team users', () => {
  const row = { id: 'one', status: 'Fail', created_at: '2026-12-18T10:00:00Z' };
  const request = { input: { leadData: { name: 'Jane Doe', email: 'jane@example.com', mobile: '9876543210' },
    outbound: { body: { FullName: 'Jane Doe', EmailAddress: 'jane@example.com', AccessKey: '[redacted]', phone: '9876543210' } } } };
  const response = { result: { response: '{"status":"Fail","message":"Invalid phone 9876543210"}' } };
  const admin = historyTransaction(row, request, response, true);
  assert.equal(admin.sent_payload.FullName, 'Jane Doe');
  assert.equal(admin.mapped_data.mobile, '9876543210');
  const team = historyTransaction(row, request, response, false);
  assert.equal(team.mapped_data.name, 'Jane Doe');
  assert.equal(team.mapped_data.email, 'jane@example.com');
  assert.equal(team.mapped_data.mobile, '[hidden]');
  assert.equal(team.sent_payload.AccessKey, '[hidden]');
  assert.equal(team.sent_payload.phone, '[hidden]');
  assert.doesNotMatch(team.response, /9876543210/);
});
