export type PushDelivery = { id: string; inbound_id?: string; name: string; email: string; mobile: string; university: string; university_id: string; status: string; variant: string; pushed_at: string; reason: string };
export type PushRetryResult = { leadId: string; requestedAt: string; batchId?: string; status: string; reason: string; row: PushDelivery };
export function canRetryPush(row: PushDelivery) {
  return ['Fail', 'failed', 'DLL_Blocked'].includes(row.status);
}
export function uniquePushRetries(rows: PushDelivery[]) {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (!canRetryPush(row)) return false;
    const email = row.email.trim().toLowerCase(), mobile = row.mobile.replace(/\D/g, '').slice(-10);
    const key = email && mobile.length === 10 ? JSON.stringify([row.university_id, email, mobile]) : row.id;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
export function pushRetryResult(row: PushDelivery, results: { lead_id: string; skipped?: boolean; status?: string; reason?: string; batch_id?: string }[], requestedAt = new Date().toISOString()): PushRetryResult {
  const result = results.find(item => item.lead_id === row.id);
  return { leadId: row.id, requestedAt, row, batchId: result?.batch_id,
    status: !result || result.skipped ? 'Skipped' : result.status || 'Needs_Review',
    reason: result?.reason || (!result ? 'This delivery changed or was already retried. Refresh the report before retrying.' : '') };
}
export function retryReason(response: unknown): string {
  if (!response) return '';
  if (typeof response === 'string') { try { return retryReason(JSON.parse(response)); } catch { return response; } }
  if (typeof response === 'object') {
    const value = response as Record<string, unknown>;
    for (const key of ['message', 'Message', 'reason', 'error', 'response']) if (value[key]) return retryReason(value[key]);
  }
  return 'University response recorded in Lead Push History.';
}


export function retryResultsCsv(results: PushRetryResult[], counsellor: { name: string; email: string }, range: { from: string; to: string }) {
  const cell = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s]*[=+\-@]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const ist = (value: string) => {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time + 330 * 60000).toISOString().slice(0, 19).replace('T', ' ') : '';
  };
  const labels: Record<string, string> = { Success: 'Success', Fail: 'Failed', failed: 'Failed', Duplicate: 'Duplicate', Rate_Limited: 'Queued - rate limit', DLL_Blocked: 'Failed - daily limit', Needs_Review: 'Needs review', Archive_Error: 'Archive error', Skipped: 'Skipped' };
  const headers = ['Counsellor name', 'Counsellor login', 'Student name', 'Email', 'Mobile', 'University', 'Result', 'Reason', 'Retry requested at (IST)', 'Contact used', 'Alternate primary', 'Original delivery ID', 'Retry batch ID', 'Report from', 'Report to'];
  const rows = results.map(result => [counsellor.name, counsellor.email, result.row.name, result.row.email, result.row.mobile, result.row.university,
    labels[result.status] || result.status, result.reason, ist(result.requestedAt), result.row.variant === 'alternate' ? 'Alternate' : 'Primary',
    result.row.variant === 'alternate' && result.status === 'Success' ? 'Yes' : 'No', result.leadId, result.batchId || '', range.from, range.to]);
  return '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}


export function canAssignRetry(result: PushRetryResult) {
  return ['Fail', 'failed', 'DLL_Blocked', 'Needs_Review', 'Archive_Error'].includes(result.status)
    && /^[0-9a-f-]{36}$/i.test(result.row.inbound_id || '');
}
export function retryAssignmentIds(results: PushRetryResult[], selected: string[]) {
  const wanted = new Set(selected);
  return [...new Set(results.filter(result => wanted.has(result.leadId) && canAssignRetry(result)).map(result => result.row.inbound_id!))];
}
