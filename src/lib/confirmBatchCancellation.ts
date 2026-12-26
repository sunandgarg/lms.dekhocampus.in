export function confirmBatchCancellation() {
  const reason = window.prompt('Why are you cancelling this batch? A reason is required and will be saved with your account and the date/time.');
  if (!reason?.trim()) return null;
  if (reason.trim().length > 1000) { window.alert('Please keep the cancellation reason within 1,000 characters.'); return null; }
  if (!window.confirm(`Cancel this batch? Remaining queued leads will not be sent.\n\nReason: ${reason.trim()}`)) return null;
  return { cancellationReason: reason.trim(), confirmed: true };
}
