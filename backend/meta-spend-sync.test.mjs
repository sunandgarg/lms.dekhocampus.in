import test from 'node:test';
import assert from 'node:assert/strict';
import { syncMetaSpend, syncWindow } from './meta-spend-sync.mjs';

function database(previous, acquired = 1) {
  const saved = new Map(); let released = false; let unlocked = false;
  const conn = { execute: async (sql, args) => {
    if (sql.includes('GET_LOCK')) return [[{ acquired }]];
    if (sql.includes('RELEASE_LOCK')) { unlocked = true; return [[]]; }
    if (sql.startsWith('SELECT')) return [[{ data: previous }]];
    saved.set(`${args[0]}/${args[1]}`, JSON.parse(args[2])); return [{}];
  }, release: () => { released = true; } };
  return { getConnection: async () => conn, saved, released: () => released, unlocked: () => unlocked };
}
const now = new Date('2026-12-23T10:00:00Z');
const good = { connected: true, accounts: [{ id: '12345', name: 'First' }, { id: '67890', name: 'Second' }], campaigns: [{ account_id: '12345', campaign_id: 'new-campaign' }], daily: [{ account_id: '12345', campaign_id: 'new-campaign', day: '2026-12-23', spend: 42 }], errors: [], daily_errors: [] };
test('sync window rolls at IST midnight and includes 28 dates', () => {
  assert.deepEqual(syncWindow(new Date('2026-12-23T18:31:00Z')), { from: '2026-11-27', to: '2026-12-24' });
});
test('both accounts and new campaigns saved once per date; restart respects next run', async () => {
  const db = database();
  const r = await syncMetaSpend(db, { now, report: async (_, from, to, options) => {
    assert.equal(options.force, true); assert.equal(to, '2026-12-23'); return good;
  } });
  assert.equal(r.status, 'ok'); assert.equal(Object.keys(r.accounts).length, 2);
  assert.equal(db.saved.size, 57);
  assert.equal(db.saved.get('_meta_spend_daily/12345:2026-12-23').campaigns[0].spend, 42);
  assert.deepEqual(db.saved.get('_meta_spend_daily/67890:2026-12-23').campaigns, []);
  assert.ok(db.released() && db.unlocked());
  const restart = database(r);
  assert.deepEqual(await syncMetaSpend(restart, { now, report: () => { throw new Error('must not run'); } }), { skipped: true });
  assert.equal(restart.saved.size, 0);
});
test('partial failure keeps last good account status and retries in 15 minutes', async () => {
  const db = database({ accounts: { '67890': { name: 'Second', last_success_at: '2026-12-22T10:00:00Z' } } });
  const r = await syncMetaSpend(db, { now, report: async () => ({ ...good, daily_errors: [{ account_id: '67890', message: 'Daily report unavailable' }] }) });
  assert.equal(r.status, 'needs_attention'); assert.equal(r.accounts['67890'].last_success_at, '2026-12-22T10:00:00Z');
  assert.equal(r.next_attempt_at, '2026-12-23T10:15:00.000Z');
  assert.equal(db.saved.size, 29);
});
test('concurrent process skips; exception releases lock without persisting secrets', async () => {
  const busy = database(null, 0);
  assert.deepEqual(await syncMetaSpend(busy), { skipped: true }); assert.ok(busy.released());
  const db = database();
  const r = await syncMetaSpend(db, { now, report: async () => { throw new Error('secret-token'); } });
  assert.equal(r.status, 'needs_attention'); assert.ok(!JSON.stringify(r).includes('secret-token'));
  assert.ok(db.released() && db.unlocked());
});
