import { randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function recordLeadDownload(db, user, { scope, lead_ids: ids } = {}) {
  if (!['filtered', 'selected'].includes(scope) || !Array.isArray(ids) || !ids.length || ids.length > 10000 ||
      ids.some((id) => typeof id !== 'string' || !UUID.test(id))) {
    throw Object.assign(new Error('Choose up to 10,000 valid leads to download'), { status: 400 });
  }
  const [testing] = await db.execute(`SELECT id FROM lms_records WHERE collection = 'inbound_leads'
    AND id IN (${ids.map(() => '?').join(',')}) AND JSON_EXTRACT(data, '$.extra_data.is_test_lead') = true LIMIT 1`, ids);
  if (testing.length) throw Object.assign(new Error('Testing leads cannot be downloaded'), { status: 409 });
  await db.execute('INSERT INTO lms_lead_downloads (id,user_id,scope,lead_count) VALUES (?,?,?,?)', [randomUUID(), user.id, scope, ids.length]);
  return { ok: true };
}
