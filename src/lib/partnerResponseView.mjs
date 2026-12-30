// A small display model, never the full partner body or outbound request.
export function partnerResponseView(status, response) {
  const clean = value => String(value).replace(/https?:\/\/[^\s"<>]+/gi, '[link hidden]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [hidden]')
    .replace(/\b(?:api[_ -]?key|secret[_ -]?key|access[_ -]?token|token|password|authorization)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '[credential hidden]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]')
    .replace(/(?<!\d)(?:\+?91[\s().-]*)?[6-9](?:[\s().-]*\d){9}(?!\d)/g, '[mobile hidden]')
    .slice(0, 500);
  const messageOf = (value, depth = 0) => {
    if (depth > 4 || value == null) return '';
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text || /^</.test(text)) return '';
      if (/^[{[\"]/.test(text)) { try { return messageOf(JSON.parse(text), depth + 1); } catch { return ''; } }
      return clean(text);
    }
    if (Array.isArray(value)) return value.slice(0, 5).map(v => messageOf(v, depth + 1)).filter(Boolean).join('; ').slice(0, 500);
    if (typeof value === 'object') {
      for (const key of ['message', 'Message', 'error', 'Error', 'errors', 'Errors', 'reason', 'response']) {
        const found = messageOf(value[key], depth + 1); if (found) return found;
      }
    }
    return '';
  };
  const raw = String(status || '').toLowerCase();
  const label = ['success','accepted','pushed'].includes(raw) ? 'Success' : raw === 'duplicate' ? 'Duplicate' :
    ['fail','failed','dll_blocked','archive_error','needs_review'].includes(raw) ? 'Failed' :
    ['rate_limited','pending','queued','processing'].includes(raw) ? 'Pending' : raw === 'skipped' ? 'Skipped' : 'Result';
  return { status: label, message: messageOf(response) || 'No response message is available yet.' };
}
