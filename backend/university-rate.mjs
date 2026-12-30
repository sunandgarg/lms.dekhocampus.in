// Shared pacing for uploads and retries. University limits apply across batches.
export function universitySendInterval(university = {}) {
  const minute = Math.min(100, Math.max(1, Number(university.leads_per_minute) || 60));
  const fiveSeconds = Math.min(100, Math.max(1, Number(university.leads_per_5_seconds) || 15));
  return Math.ceil(Math.max(60_000 / minute, 5_000 / fiveSeconds));
}

export function universityPacingDelay(university, now = Date.now()) {
  const recent = (Array.isArray(university.recent_push_at_ms) ? university.recent_push_at_ms : [])
    .map(Number).filter(at => Number.isFinite(at) && at <= now);
  const last = Math.max(0, Number(university.last_push_at_ms) || 0, ...recent);
  return Math.max(0, last + universitySendInterval(university) - now);
}
