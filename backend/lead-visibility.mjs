import { randomBytes, randomUUID } from 'node:crypto';
import { isAdmin } from './access.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const challenges = new Map();

function fail(status, message) { throw Object.assign(new Error(message), { status }); }

function validatedIds(user, leadIds) {
  if (!isAdmin(user)) fail(403, 'Admin access required');
  if (!Array.isArray(leadIds) || !leadIds.length || leadIds.length > 100 || leadIds.some((id) => !UUID.test(id))) {
    fail(400, 'Choose 1 to 100 valid leads');
  }
  return [...new Set(leadIds)].sort();
}

export function prepareLeadDeletion(user, leadIds) {
  const ids = validatedIds(user, leadIds);
  const token = randomBytes(32).toString('base64url');
  for (const [key, challenge] of challenges) if (challenge.expires < Date.now()) challenges.delete(key);
  challenges.set(token, { actor: user.id, ids, expires: Date.now() + 5 * 60_000 });
  return { token, count: ids.length, expires_in_seconds: 300 };
}

export async function hideLeads(db, user, leadIds, { token, reason, confirmation, ip = '' } = {}) {
  const ids = validatedIds(user, leadIds);
  const challenge = challenges.get(token);
  if (!challenge || challenge.actor !== user.id || challenge.expires < Date.now() ||
      JSON.stringify(challenge.ids) !== JSON.stringify(ids)) fail(403, 'Restart the deletion confirmation');
  if (confirmation !== `DELETE ${ids.length}` || String(reason || '').trim().length < 10 || String(reason).length > 500) {
    fail(400, 'Enter a reason and type the exact confirmation');
  }
  challenges.delete(token);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const placeholders = ids.map(() => '?').join(',');
    const [found] = await connection.execute(
      `SELECT id, data, collection FROM lms_records WHERE collection IN ('leads', 'inbound_leads') AND id IN (${placeholders}) FOR UPDATE`, ids);
    if (found.length !== ids.length) fail(404, 'A selected lead was not found');
    const visible = found.filter((row) => !row.data.deleted_at);
    if (visible.some((row) => row.collection === 'leads' && row.data.status === 'Retrying')) {
      fail(409, 'A lead is being retried. Wait for delivery to finish before deleting it.');
    }
    const batchIds = [...new Set(visible.filter((row) => row.collection === 'inbound_leads')
      .flatMap((row) => Array.isArray(row.data.batch_ids) ? row.data.batch_ids : []).filter((id) => UUID.test(id)))];
    if (batchIds.length) {
      const [active] = await connection.execute(
        `SELECT id FROM lms_records WHERE collection = 'upload_batches' AND id IN (${batchIds.map(() => '?').join(',')})
         AND record_status IN ('uploading', 'scheduled', 'processing', 'paused') LIMIT 1`, batchIds);
      if (active.length) fail(409, 'Stop or finish this lead’s active push before deleting it.');
    }
    const requestId = randomUUID();
    const timestamp = new Date().toISOString();
    for (const row of visible) {
      await connection.execute(`INSERT INTO lms_lead_deletion_audit
        (id, request_id, lead_id, collection, actor_id, reason, method, request_ip, snapshot)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [randomUUID(), requestId, row.id, row.collection,
          user.id, String(reason).trim(), 'All Leads four-step confirmation', String(ip).slice(0, 64), JSON.stringify(row.data)]);
    }
    const [result] = await connection.execute(
      `UPDATE lms_records SET data = JSON_SET(data, '$.deleted_at', ?, '$.deleted_by', ?, '$.deletion_request_id', ?, '$.deletion_reason', ?)
       WHERE collection IN ('leads', 'inbound_leads') AND id IN (${placeholders})
         AND JSON_EXTRACT(data, '$.deleted_at') IS NULL`,
      [timestamp, user.id, requestId, String(reason).trim(), ...ids]);
    if (result.affectedRows !== visible.length) fail(409, 'Lead visibility changed; restart deletion');
    await connection.commit();
    return { deleted: result.affectedRows, request_id: requestId };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
