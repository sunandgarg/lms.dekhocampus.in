import { executeRecords } from './records.mjs';

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export async function updateUniversityLimits(db, input) {
  const id = String(input?.university_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) invalid('Choose a university');
  const field = input?.field;
  if (!['leads_per_minute', 'leads_per_5_seconds', 'daily_lead_limit', 'pause_on_consecutive_errors'].includes(field)) invalid('Invalid limit setting');

  const value = input?.value;
  if (field === 'leads_per_minute' && (!Number.isInteger(value) || value < 1 || value > 100)) invalid('Choose 1 to 100 leads per minute');
  if (field === 'leads_per_5_seconds' && (!Number.isInteger(value) || value < 1 || value > 100)) invalid('Choose 1 to 100 leads per 5 seconds');
  if (field === 'daily_lead_limit' && value !== null && (!Number.isInteger(value) || value < 1 || value > 1_000_000)) invalid('Choose a daily limit from 1 to 1,000,000, or leave it blank');
  if (field === 'pause_on_consecutive_errors' && typeof value !== 'boolean') invalid('Choose whether to pause after 25 consecutive failed or duplicate leads');

  if (field === 'leads_per_minute') {
    const { data: setting } = await executeRecords(db, { table: 'app_settings', select: 'value', single: true,
      filters: [{ field: 'key', op: 'eq', value: 'rate_limit_config' }] });
    let config = {};
    try { config = typeof setting?.value === 'string' ? JSON.parse(setting.value) : setting?.value || {}; } catch { /* invalid stored setting is ignored */ }
    if (config?.admin_locked) invalid('Rate limit is locked by admin', 403);
  }

  const isBoolean = field === 'pause_on_consecutive_errors';
  const [result] = await db.execute(`UPDATE lms_records SET data = JSON_SET(data, '$.${field}', ${isBoolean ? "JSON_EXTRACT(?, '$')" : '?'}) WHERE collection = 'universities' AND id = ?`, [isBoolean ? JSON.stringify(value) : value, id]);
  if (!result.affectedRows) invalid('University not found', 404);
  const { data: university } = await executeRecords(db, { table: 'universities', select: `id,${field}`, single: true,
    filters: [{ field: 'id', op: 'eq', value: id }] });
  const saved = university?.[field] ?? null;
  if (['leads_per_minute', 'leads_per_5_seconds'].includes(field) ? Number(saved) !== value : saved !== value) invalid('Setting was not saved. Please try again.', 409);
  return { university_id: id, field, value: saved };
}
