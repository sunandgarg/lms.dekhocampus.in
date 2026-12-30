interface SelectedLead {
  id: string;
  isInbound?: boolean;
  status: string;
  deliveries: { id: string; fail_count?: number; status: string }[];
}

export function retryHistoryForSelection<T>(selected: T[], all: T[], identity: (lead: T) => string): T[] {
  const contacts = new Set(selected.map(identity));
  return all.filter((lead) => contacts.has(identity(lead)));
}

export function retryCandidatesForUniversities<T extends { universityId: string; id?: string; email?: string; mobile?: string; inboundId?: string }>(candidates: T[], universityIds: string[]): T[] {
  const selected = new Set(universityIds);
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (!selected.has(candidate.universityId)) return false;
    const email=String(candidate.email||'').trim().toLowerCase();
    const mobile=String(candidate.mobile||'').replace(/\D/g,'').slice(-10);
    const key=email&&!email.includes('*')&&mobile.length===10
      ? JSON.stringify([candidate.universityId,email,mobile])
      : candidate.inboundId ? JSON.stringify([candidate.universityId,candidate.inboundId]) : null;
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
}

export function retrySources(selected: SelectedLead[], onlyBatchId?: string, includeSettled = false) {
  return {
    directIds: onlyBatchId ? [] : selected.filter((lead) => !lead.isInbound && (includeSettled || lead.status === 'Failed')).map((lead) => lead.id),
    batchIds: onlyBatchId ? [onlyBatchId] : [...new Set(selected.filter((lead) => lead.isInbound)
      .flatMap((lead) => lead.deliveries.filter((batch) => includeSettled || Number(batch.fail_count || 0) > 0 || batch.status === 'failed')
        .map((batch) => batch.id)))],
  };
}

export function retryResultRows(
  candidates: { id: string; universityId: string; universityName: string; inboundId?: string; name?: string; email?: string; mobile?: string }[],
  results: { lead_id: string; skipped?: boolean; status?: string; reason?: string; batch_id?: string }[],
) {
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  return results.flatMap((result) => {
    const candidate = byId.get(result.lead_id);
    return candidate ? [{ universityId: candidate.universityId, universityName: candidate.universityName,
      name: candidate.name, email: candidate.email, mobile: candidate.mobile,
      status: result.skipped ? 'Skipped' : result.status || 'Needs review',
      reason: result.reason, batchId: result.batch_id, leadId: result.lead_id,
      inboundId: result.skipped ? undefined : candidate.inboundId }] : [];
  });
}

export async function waitForRetry(
  control: { current: 'running' | 'paused' | 'stopped' },
  resume: { current: (() => void) | null },
) {
  if (control.current === 'paused') {
    await new Promise<void>((resolve) => { resume.current = resolve; });
    resume.current = null;
  }
  return control.current !== 'stopped';
}

// Settle both in-flight requests even if one fails, so no confirmed result is lost.
export async function runRetryPair<T, R>(items: T[], send: (item: T) => Promise<R>, onResult: (result: R) => void) {
  if (items.length > 2) throw new Error('At most two retry requests may run together');
  const completed = await Promise.allSettled(items.map(async item => onResult(await send(item))));
  const failure = completed.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) throw failure.reason;
}
