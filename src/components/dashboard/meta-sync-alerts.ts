import type { Report } from './campaign-report-model';
export function metaSyncAlerts(meta: Report['meta'], now = Date.now()) {
  const sync = meta.auto_sync;
  const names: Record<string, string> = { '3847208532189248': 'DekhoCampus', '1331452808749081': 'MyCollegeApply' };
  for (const a of meta.accounts) names[a.id] = a.name;
  for (const [id, a] of Object.entries(sync?.accounts || {})) names[id] = a.name;
  const errors = [...meta.errors, ...(meta.daily_errors || []), ...(sync?.status === 'needs_attention' ? sync.errors || [] : [])];
  if (sync?.attempted_at && now - Date.parse(sync.attempted_at) > 2 * 3600000) {
    for (const id of Object.keys(sync.accounts || {})) errors.push({ account_id: id, message: 'Automatic cost sync has not checked this account for over 2 hours. Ask your admin to check the server sync.' });
  }
  const unique = new Map<string, { account: string; reason: string; reconnect: boolean }>();
  for (const e of errors) {
    const account = e.account_id ? names[e.account_id] || `Ad account ${e.account_id}` : 'Connected Meta accounts';
    const reconnect = !/no reconnection/i.test(e.message) && /token|expired|reconnect|permission|access unavailable/i.test(e.message);
    unique.set(`${account}|${e.message}`, { account, reason: e.message, reconnect });
  }
  return [...unique.values()];
}
