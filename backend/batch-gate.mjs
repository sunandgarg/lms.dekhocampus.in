import { isDailyLimit, isShortRateLimit } from './partner-rate-limit.mjs';

// The persisted batch state survives restarts; this in-process gate closes the
// small gap between the final database check and starting an HTTP request.
const halted = new Set();

export function haltBatch(batchId) { halted.add(batchId); }
export function unhaltBatch(batchId) { halted.delete(batchId); }
export function batchHalted(batchId) { return halted.has(batchId); }

export function applyBatchSafety(batch, result, leadIndex) {
  const status = String(result?.status || '');
  const message = String(result?.response || '');
  if (status === 'Rate_Limited') return false;
  const limitHit = !batch.continue_past_limit && (status === 'DLL_Blocked' ||
    !isShortRateLimit(result?.httpStatus, message) &&
    !['Success', 'Duplicate', 'Cancelled'].includes(status) &&
    (isDailyLimit(message) || /(?:limit|quota|cap)[^\n]{0,80}(?:reached|exhausted|exceeded|hit|full|complete)|(?:reached|exhausted|exceeded|hit|full|complete)[^\n]{0,80}(?:limit|quota|cap)/i.test(message)));
  if (!['Success', 'Duplicate', 'Cancelled'].includes(status) && message) {
    let reason = message;
    try { const parsed = JSON.parse(message); reason = String(parsed.message || parsed.error || message); }
    catch { /* Keep a plain-text partner response. */ }
    const summary = reason.replace(/\s+/g, ' ').slice(0, 300);
    batch.error_message = summary.startsWith('Row validation:') ? summary : `Partner rejected lead: ${summary}`;
  }
  if (status !== 'Cancelled') batch.consecutive_fail_count = status === 'Success'
    ? 0 : Number(batch.consecutive_fail_count || 0) + 1;
  const pauseCount = Number(batch.consecutive_error_pause_count || 0);
  const threshold = pauseCount === 0 ? 25 : pauseCount === 1 ? 50 : Infinity;
  if (!limitHit && (batch.pause_on_consecutive_errors === false || Number(batch.consecutive_fail_count || 0) < threshold)) return false;
  batch.status = 'paused';
  batch.is_paused = true;
  batch.paused_at = new Date().toISOString();
  if (limitHit) {
    const index = Number.isInteger(leadIndex) ? leadIndex : Number(batch.processed_count || 1) - 1;
    batch.limit_hit_index = Number.isInteger(batch.limit_hit_index) ? Math.min(batch.limit_hit_index, index) : index;
    batch.safety_pause_reason = status === 'DLL_Blocked'
      ? 'LMS daily limit reached. Download the remaining leads for tomorrow.'
      : 'Daily limit exhausted at the University API. Download the remaining leads for tomorrow.';
  } else {
    batch.consecutive_error_pause_count = pauseCount + 1;
    batch.safety_pause_reason = `${threshold} leads failed or were duplicates consecutively. Check the partner responses before continuing.`;
  }
  batch.error_message = batch.safety_pause_reason;
  return true;
}
