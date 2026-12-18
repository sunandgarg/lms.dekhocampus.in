import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finishOrQueueBatch } from './inbound.mjs';

test('a throttled API intake lead stays queued for the server worker', async () => {
  const batch = { status: 'processing', processed_count: 0 };
  const updates = [];
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      if (sql.startsWith('SELECT')) return [[{ data: batch }]];
      updates.push({ sql, params });
      return [[]];
    } };
  const task = { batchId: 'batch-1', universityId: 'university-1', leadData: { name: 'Student' } };
  const before = Date.now();
  await finishOrQueueBatch({ getConnection: async () => connection }, task,
    { status: 'Rate_Limited', retryAfterMs: 5_000 });
  assert.ok(batch.next_send_at_ms >= before + 5_000);
  assert.equal(updates.find(({ sql }) => sql.includes('INSERT INTO lms_lead_queue')).params[0], 'batch-1');
  assert.equal(JSON.parse(updates.find(({ sql }) => sql.includes('INSERT INTO lms_lead_queue')).params[1]).leadIndex, 0);
});
