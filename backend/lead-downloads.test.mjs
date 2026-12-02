import test from 'node:test';
import assert from 'node:assert/strict';
import { recordLeadDownload } from './lead-downloads.mjs';

const id = '11111111-1111-4111-8111-111111111111';

test('records downloads even when a paged lead list repeats an ID', async () => {
  const calls = [];
  const db = { execute: async (...args) => { calls.push(args); return [[]]; } };
  assert.deepEqual(await recordLeadDownload(db, { id }, { scope: 'filtered', lead_ids: [id] }), { ok: true });
  assert.equal(calls[0][1][1], id);
  assert.equal(calls[0][1][3], 1);
  assert.deepEqual(await recordLeadDownload(db, { id }, { scope: 'selected', lead_ids: [id, id] }), { ok: true });
  assert.equal(calls[1][1][3], 2);
  await assert.rejects(recordLeadDownload(db, { id }, { scope: 'filtered', lead_ids: ['not-a-lead'] }), { status: 400 });
  assert.equal(calls.length, 2);
});
