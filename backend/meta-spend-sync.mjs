import { metaPerformance } from './campaign-performance.mjs';

const COLLECTION = '_meta_spend_sync';
const parse = data => typeof data === 'string' ? JSON.parse(data) : data;
const save = (db, collection, id, data) => db.execute(
  'INSERT INTO lms_records(collection,id,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)',
  [collection, id, JSON.stringify(data)],
);

export function syncWindow(now) {
  const end = new Date(now.getTime() + 330 * 60000);
  const to = end.toISOString().slice(0, 10);
  end.setUTCDate(end.getUTCDate() - 27);
  return { from: end.toISOString().slice(0, 10), to };
}

// Durable hourly catch-up; a dedicated connection keeps the advisory lock owned
// throughout the sync, including across multiple application processes.
export async function syncMetaSpend(db, { now = new Date(), report = metaPerformance } = {}) {
  const conn = await db.getConnection();
  let locked = false;
  try {
    const [lock] = await conn.execute("SELECT GET_LOCK('lms_meta_spend_sync',0) acquired");
    locked = Number(lock[0]?.acquired) === 1;
    if (!locked) return { skipped: true };
    const [records] = await conn.execute('SELECT data FROM lms_records WHERE collection=? AND id=?', [COLLECTION, 'status']);
    const previous = parse(records[0]?.data) || {};
    if (Date.parse(previous.next_attempt_at) > now.getTime()) return { skipped: true };
    const { from, to } = syncWindow(now);
    const attempted_at = now.toISOString();
    try {
      const result = await report(db, from, to, { force: true });
      const errors = [...(result.errors || []), ...(result.daily_errors || [])];
      const accounts = { ...(previous.accounts || {}) };
      for (const account of result.accounts || []) {
        if (errors.some(e => e.account_id === account.id)) continue;
        // Replace each account/day snapshot, including empty days. Never add
        // refreshed spending on top of previously synced amounts.
        const rows = (result.daily || []).filter(r => r.account_id === account.id);
        for (let day = from; day <= to;) {
          await save(conn, '_meta_spend_daily', `${account.id}:${day}`, {
            account_id: account.id, account_name: account.name, day,
            synced_at: attempted_at, campaigns: rows.filter(r => r.day === day),
          });
          day = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
        }
        accounts[account.id] = { name: account.name, last_success_at: attempted_at, campaigns: result.campaigns.filter(c => c.account_id === account.id).length };
      }
      const complete = result.connected && !errors.length && (result.accounts || []).length > 0;
      const status = {
        enabled: true, interval_minutes: 60, attempted_at, from, to, accounts,
        last_success_at: complete ? attempted_at : previous.last_success_at || null,
        status: complete ? 'ok' : 'needs_attention',
        errors: errors.length ? errors : complete ? [] : [{ message: 'No reporting accounts connected.' }],
        next_attempt_at: new Date(now.getTime() + (complete ? 60 : 15) * 60000).toISOString(),
      };
      await save(conn, COLLECTION, 'status', status);
      return status;
    } catch {
      // Preserve successful history and never store raw API exceptions/tokens.
      const status = { ...previous, enabled: true, interval_minutes: 60, attempted_at, status: 'needs_attention', errors: [{ message: 'Background spend sync failed. Retrying automatically.' }], next_attempt_at: new Date(now.getTime() + 15 * 60000).toISOString() };
      await save(conn, COLLECTION, 'status', status);
      return status;
    }
  } finally {
    try { if (locked) await conn.execute("SELECT RELEASE_LOCK('lms_meta_spend_sync')"); }
    finally { conn.release(); }
  }
}
