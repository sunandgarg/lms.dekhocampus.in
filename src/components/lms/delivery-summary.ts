export interface LeadDelivery {
  id: string;
  university_id?: string;
  status: string;
  isInbound?: boolean;
  success_count?: number;
  duplicate_count?: number;
  fail_count?: number;
  error_message?: string;
  universities?: { name?: string };
}

export function deliveryResult(batch: LeadDelivery): 'Pushed' | 'Duplicate' | 'Failed' | 'Pending' {
  if (Number(batch.success_count) > 0) return 'Pushed';
  if (Number(batch.duplicate_count) > 0) return 'Duplicate';
  if (Number(batch.fail_count) > 0 || ['failed', 'cancelled', 'completed'].includes(String(batch.status).toLowerCase())) return 'Failed';
  return 'Pending';
}

export function acceptedDestinations(history: { deliveries: LeadDelivery[] }[]) {
  return new Set(history.flatMap((lead) => lead.deliveries)
    .filter((batch) => ['Pushed', 'Duplicate'].includes(deliveryResult(batch)))
    .map((batch) => batch.university_id || batch.universities?.name || batch.id));
}

export function destinationResult(history: { deliveries: LeadDelivery[] }[], universityId: string) {
  const attempts = history.flatMap((lead) => lead.deliveries).filter((batch) => batch.university_id === universityId);
  const accepted = attempts.find((batch) => deliveryResult(batch) === 'Pushed') ||
    attempts.find((batch) => deliveryResult(batch) === 'Duplicate');
  return accepted ? deliveryResult(accepted) : attempts.length ? deliveryResult(attempts[0]) : 'Not sent';
}

export function summarizeDeliveries(history: { deliveries: LeadDelivery[] }[]) {
  // History is newest first; each university contributes only its latest delivery.
  const byUniversity = new Map<string, LeadDelivery>();
  for (const lead of history) for (const batch of lead.deliveries) {
    const key = batch.universities?.name || batch.id;
    if (!byUniversity.has(key)) byUniversity.set(key, batch);
  }
  const deliveries = [...byUniversity.values()];
  return {
    deliveries,
    pushed: deliveries.filter((batch) => deliveryResult(batch) === 'Pushed').length,
    notPushed: deliveries.filter((batch) => ['Failed', 'Duplicate'].includes(deliveryResult(batch))).length,
    pending: deliveries.filter((batch) => deliveryResult(batch) === 'Pending').length,
  };
}

// Keep the submitted selection separate from the table selection cleared on refresh.
export function pushResultHistories<T extends { id: string }>(leads: T[], submittedIds: string[], identity: (lead: T) => string): T[][] {
  const ids = new Set(submittedIds);
  const contacts = new Set(leads.filter(lead => ids.has(lead.id)).map(identity));
  const groups = new Map<string, T[]>();
  for (const lead of leads) {
    const key = identity(lead);
    if (!contacts.has(key)) continue;
    const group = groups.get(key) || [];
    group.push(lead);
    groups.set(key, group);
  }
  return [...groups.values()];
}
