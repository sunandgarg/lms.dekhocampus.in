import { executeRecords } from './records.mjs';

export function applyAttributionRules(lead, leadData, rules) {
  const original = { source: lead.source, medium: leadData.leadMedium, campaign: lead.campaign };
  const matches = (actual, expected) => {
    const value = String(expected || '').trim().toLowerCase();
    const incoming = String(actual || '').trim().toLowerCase();
    return value.startsWith('*') && value.endsWith('*') && value.length > 2
      ? incoming.includes(value.slice(1, -1)) : incoming === value;
  };
  const applied = new Set();
  const ordered = Array.isArray(rules) ? [...rules].sort((a, b) =>
    ['source', 'medium', 'campaign'].filter((field) => String(b?.match?.[field] || '').trim()).length -
    ['source', 'medium', 'campaign'].filter((field) => String(a?.match?.[field] || '').trim()).length) : [];
  for (const rule of ordered) {
    if (!rule || rule.enabled === false) continue;
    if (!['source', 'medium', 'campaign'].some((field) => String(rule.match?.[field] || '').trim())) continue;
    if (!['source', 'medium', 'campaign'].some((field) => String(rule.set?.[field] || '').trim())) continue;
    if (!['source', 'medium', 'campaign'].every((field) =>
      !String(rule.match?.[field] || '').trim() ||
      matches(original[field], rule.match[field]))) continue;
    for (const field of ['source', 'medium', 'campaign']) {
      const value = String(rule.set?.[field] || '').trim();
      if (!value || applied.has(field)) continue;
      if (field === 'medium') leadData.leadMedium = value;
      else lead[field] = value;
      applied.add(field);
    }
    leadData.leadSource = lead.source;
    leadData.leadCampaign = lead.campaign;
    if (applied.size === 3) break;
  }
  return { lead, leadData };
}

export async function applySavedAttributionRules(db, lead, leadData) {
  const { data } = await executeRecords(db, { table: 'app_settings', select: 'value',
    filters: [{ field: 'key', op: 'eq', value: 'lead_attribution_rules' }], single: true });
  if (!data?.value) return { lead, leadData };
  try { return applyAttributionRules(lead, leadData, JSON.parse(data.value)); }
  catch { return { lead, leadData }; }
}
