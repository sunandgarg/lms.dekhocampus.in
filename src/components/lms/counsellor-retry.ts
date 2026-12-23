export type PushDelivery = { id: string; name: string; email: string; mobile: string; university: string; university_id: string; status: string; variant: string; pushed_at: string; reason: string };
export type PushRetryResult = { leadId: string; batchId?: string; status: string; reason: string; row: PushDelivery };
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
export function pushRetryResult(row: PushDelivery, results: { lead_id: string; skipped?: boolean; status?: string; reason?: string; batch_id?: string }[]): PushRetryResult {
  const result = results.find(item => item.lead_id === row.id);
  return { leadId: row.id, row, batchId: result?.batch_id,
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
