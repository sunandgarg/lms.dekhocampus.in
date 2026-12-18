import { maskContactData } from './mask-contact.mjs';
import { partnerResponseSummary } from './access.mjs';

export function visibleHistoryPayload(value, admin) {
  if (admin) return value;
  if (Array.isArray(value)) return value.map((item) => visibleHistoryPayload(item, false));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [key, visibleHistoryPayloadField(item, key)]));
  return '[hidden]';
}

function visibleHistoryPayloadField(value, key) {
  if (value && typeof value === 'object') return visibleHistoryPayload(value, false);
  if (/^(?:name|full_?name|first_?name|last_?name|student_?name|email|email_?address)$/i.test(key)) {
    return String(value ?? '');
  }
  return '[hidden]';
}

export function historyTransaction(row, request, response, admin) {
  const input = request?.input || {};
  return {
    id: row.id,
    created_at: row.created_at,
    status: row.status,
    http_status: row.http_status,
    mapped_data: input.leadData ? visibleHistoryPayload(input.leadData, admin) : null,
    sent_payload: input.outbound?.body == null ? null : visibleHistoryPayload(input.outbound.body, admin),
    response: admin ? response?.result ?? null : maskContactData(partnerResponseSummary(response?.result?.response || response?.result?.error || '')),
  };
}
