const pending = new Set(['processing', 'uploading', 'pending', 'scheduled', 'queued', 'rate_limited']);
export function prontoStatus(status) {
  const key = String(status || '').toLowerCase().trim();
  if (key === 'success') return { label: 'Primary · Accepted', tone: 'success', retryable: false };
  if (key === 'duplicate') return { label: 'Secondary · Already registered', tone: 'duplicate', retryable: false };
  if (key === 'fail' || key === 'failed') return { label: 'Failed · Not accepted', tone: 'failed', retryable: true };
  if (key === 'needs_review' || key === 'needs review') return { label: 'Needs review · Outcome not confirmed', tone: 'review', retryable: false };
  if (pending.has(key)) return { label: 'Waiting for response', tone: 'pending', retryable: false };
  if (key === 'not attempted') return { label: 'Not attempted', tone: 'pending', retryable: true };
  return { label: status || 'Outcome not confirmed', tone: 'review', retryable: false };
}

export function hasProntoRetry(previousResults = []) {
  return previousResults.some(row => prontoStatus(row.status).retryable);
}
