import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBatchPages } from './batchPages.mjs';
test('includes older scheduled batches beyond the first page', async () => {
  const records = Array.from({length: 1201}, (_, id) => ({id: String(id)}));
  const calls = [];
  const data = await fetchBatchPages(() => ({range: async (from, to) => {
    calls.push([from, to]); return {data: records.slice(from, to + 1)};
  }}));
  assert.equal(data.length, 1201);
  assert.deepEqual(calls, [[0,499],[500,999],[1000,1499]]);
});
test('does not return incomplete history when a later page fails', async () => {
  await assert.rejects(fetchBatchPages(() => ({range: async from => from === 0
    ? {data: Array.from({length:500}, (_,id)=>({id}))}
    : {error:new Error('Connection lost')}})), /Connection lost/);
});

test('scheduled history uses run date while keeping upload date available', async () => {
  const { historyDate } = await import('./batchPages.mjs');
  const batch = {created_at:'2026-12-19T12:51:36Z',scheduled_at:'2026-12-20T10:00:00Z'};
  assert.equal(historyDate(batch),'2026-12-20T10:00:00Z');
  assert.equal(historyDate(batch,'upload'),'2026-12-19T12:51:36Z');
  assert.equal(historyDate({...batch, completed_at:'2026-12-21T00:10:00Z'}),'2026-12-20T10:00:00Z');
});

test('a next-day schedule appears on both days without duplicating the batch', async () => {
  const { matchesHistoryWindow, pendingOnHistoryDay } = await import('./batchPages.mjs');
  const batch = {created_at:'2026-12-19T12:00:00Z',scheduled_at:'2026-12-20T10:00:00Z',completed_at:'2026-12-20T11:00:00Z',status:'completed'};
  for (const day of [19,20]) assert.equal(matchesHistoryWindow(batch,'activity',Date.parse(`2026-12-${day}T00:00:00Z`),Date.parse(`2026-12-${day}T23:59:59Z`)),true);
  assert.equal(pendingOnHistoryDay(batch,Date.parse('2026-12-19T23:59:59Z')),true);
  assert.equal(pendingOnHistoryDay(batch,Date.parse('2026-12-20T23:59:59Z')),false);
  assert.equal(matchesHistoryWindow(batch,'activity',Date.parse('2026-12-21T00:00:00Z'),Date.parse('2026-12-21T23:59:59Z')),false);
  assert.equal(matchesHistoryWindow(batch,'upload',Date.parse('2026-12-20T00:00:00Z'),Date.parse('2026-12-20T23:59:59Z')),false);
});
