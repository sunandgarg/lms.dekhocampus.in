// The persisted batch state survives restarts; this in-process gate closes the
// small gap between the final database check and starting an HTTP request.
const halted = new Set();

export function haltBatch(batchId) { halted.add(batchId); }
export function unhaltBatch(batchId) { halted.delete(batchId); }
export function batchHalted(batchId) { return halted.has(batchId); }

export function applyBatchSafety(batch, result, leadIndex) {
  const status = String(result?.status || '');
  const message = String(result?.response || '');
  const limitHit = status === 'DLL_Blocked' ||
    !['Success', 'Duplicate', 'Cancelled'].includes(status) &&
    /(?:limit|quota|cap)[^\n]{0,80}(?:reached|exhausted|exceeded|hit|full|complete)|(?:reached|exhausted|exceeded|hit|full|complete)[^\n]{0,80}(?:limit|quota|cap)|(?:daily|per day|today)[^\n]{0,40}(?:limit|quota|cap)/i.test(message);
  if (!['Success', 'Duplicate', 'Cancelled'].includes(status) && message) {
    let reason = message;
    try { const parsed = JSON.parse(message); reason = String(parsed.message || parsed.error || message); }
    catch { /* Keep a plain-text partner response. */ }
    batch.error_message = `Partner rejected lead: ${reason.replace(/\s+/g, ' ').slice(0, 300)}`;
  }
  batch.consecutive_fail_count = !['Success', 'Duplicate', 'Cancelled'].includes(status)
    ? Number(batch.consecutive_fail_count || 0) + 1 : 0;
  const duplicateSinceContinue = Number(batch.duplicate_count || 0) - Number(batch.duplicate_pause_baseline || 0);
  if (!limitHit && batch.consecutive_fail_count < 25 && duplicateSinceContinue < 25) return false;
  batch.status = 'paused';
  batch.is_paused = true;
  batch.paused_at = new Date().toISOString();
  if (limitHit) {
    const index = Number.isInteger(leadIndex) ? leadIndex : Number(batch.processed_count || 1) - 1;
    batch.limit_hit_index = Number.isInteger(batch.limit_hit_index) ? Math.min(batch.limit_hit_index, index) : index;
    batch.safety_pause_reason = 'Daily limit reached. Download the remaining leads for tomorrow.';
  } else if (duplicateSinceContinue >= 25) {
    batch.safety_pause_reason = '25 leads were duplicates since the last review. Check the partner responses before continuing.';
  } else {
    batch.safety_pause_reason = '25 leads failed consecutively. Check the partner responses and discuss before continuing.';
  }
  batch.error_message = batch.safety_pause_reason;
  return true;
}
