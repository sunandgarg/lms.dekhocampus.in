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
  assert.equal(batch.is_paused, false);
  assert.equal(batch.is_cancelled, false);
  assert.ok(batch.next_send_at_ms >= before + 5_000);
  assert.equal(updates.find(({ sql }) => sql.includes('INSERT INTO lms_lead_queue')).params[0], 'batch-1');
  assert.equal(JSON.parse(updates.find(({ sql }) => sql.includes('INSERT INTO lms_lead_queue')).params[1]).leadIndex, 0);
});

test('queue handoff preserves an explicitly paused or cancelled batch', async () => {
  const batch={status:'paused',is_paused:true,is_cancelled:true};
  const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql)=>sql.startsWith('SELECT')?[[{data:batch}]]:[[]]};
  await finishOrQueueBatch({getConnection:async()=>connection},{batchId:'b'}, {status:'Rate_Limited',retryAfterMs:500});
  assert.equal(batch.is_paused,true);
  assert.equal(batch.is_cancelled,true);
});
