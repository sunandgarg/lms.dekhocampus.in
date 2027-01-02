import { retryDatabaseLock } from './db-lock-retry.mjs';
import {randomUUID} from 'node:crypto';
import { processLead } from './lead-processor.mjs';
import { haltBatch, unhaltBatch, batchHalted, applyBatchSafety } from './batch-gate.mjs';

function bad(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export async function enqueueLeads(db, batchId, tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 100) bad('Send 1 to 100 leads per request');
  const [rows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ?", [batchId]);
  const batch = rows[0]?.data;
  if (!batch || batch.status !== 'uploading') bad('Batch is not accepting leads', 409);
  const values = [];
  for (const item of tasks) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= Number(batch.total_leads) ||
        !item.leadData || typeof item.leadData !== 'object' || Array.isArray(item.leadData)) bad('Invalid lead index or data');
    const mapping = item.apiConfig && typeof item.apiConfig === 'object' ? item.apiConfig : {};
    const task = { universityId: batch.university_id, batchId, leadIndex: item.index,
      sourceLabel: batch.source_label || '', leadData: item.leadData,
      apiConfig: { columnMapping: mapping.columnMapping, customColumnMapping: mapping.customColumnMapping,
        apiTimeoutSeconds: mapping.apiTimeoutSeconds } };
    if (JSON.stringify(task).length > 100_000) bad('Lead data is too large');
    values.push([batchId, item.index, JSON.stringify(task)]);
  }
  values.sort((a, b) => a[1] - b[1]);
  await retryDatabaseLock(() => db.query('INSERT INTO lms_lead_queue (batch_id, lead_index, task) VALUES ? ON DUPLICATE KEY UPDATE batch_id = batch_id', [values]));
  return { accepted: tasks.length };
}

export async function sealQueue(db, batchId) {
  return retryDatabaseLock(() => sealQueueOnce(db, batchId));
}

async function sealQueueOnce(db, batchId) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ? FOR UPDATE", [batchId]);
    const batch = rows[0]?.data;
    if (!batch || batch.status !== 'uploading') bad('Batch is not ready', 409);
    const [counts] = await connection.execute('SELECT COUNT(*) AS count FROM lms_lead_queue WHERE batch_id = ?', [batchId]);
    if (counts[0].count !== Number(batch.total_leads)) bad('Some leads have not been queued', 409);
    batch.status = batch.scheduled_at && new Date(batch.scheduled_at).getTime() > Date.now() ? 'scheduled' : 'processing';
    await connection.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), batchId]);
    await connection.commit();
    return { queued: counts[0].count, status: batch.status, scheduled_at: batch.scheduled_at || null };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export async function claimNext(db) {
  return retryDatabaseLock(() => claimNextOnce(db));
}

async function claimNextOnce(db) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`SELECT b.id AS batch_id, b.data AS batch
      FROM lms_records b
      LEFT JOIN lms_records u ON u.collection = 'universities' AND u.id = b.record_university_id
      WHERE b.collection = 'upload_batches' AND b.record_status = 'processing'
      AND JSON_EXTRACT(b.data, '$.is_paused') != true AND JSON_EXTRACT(b.data, '$.is_cancelled') != true
      AND COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.next_send_at_ms')) AS UNSIGNED), 0) <= ?
      AND EXISTS (SELECT 1 FROM lms_lead_queue waiting WHERE waiting.batch_id = b.id AND waiting.status = 'queued')
      AND (SELECT COUNT(*) FROM lms_lead_queue in_flight
        WHERE in_flight.batch_id = b.id AND in_flight.status = 'processing') <
        LEAST(5, GREATEST(1, COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.push_concurrency')) AS UNSIGNED), 2)),
          CASE WHEN COALESCE(JSON_UNQUOTE(JSON_EXTRACT(u.data, '$.pause_on_consecutive_errors')), 'false') <> 'true'
            OR COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.consecutive_error_pause_count')) AS UNSIGNED), 0) >= 2 THEN 5
            ELSE GREATEST(1, 50
              - COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.consecutive_fail_count')) AS UNSIGNED), 0)) END)
      ORDER BY COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(b.data, '$.next_send_at_ms')) AS UNSIGNED), 0), b.created_at
      LIMIT 1 FOR UPDATE SKIP LOCKED`, [Date.now()]);
    if (!rows.length) { await connection.rollback(); return null; }
    const [queued] = await connection.execute(`SELECT lead_index, task FROM lms_lead_queue
      WHERE batch_id = ? AND status = 'queued' ORDER BY lead_index LIMIT 1 FOR UPDATE`, [rows[0].batch_id]);
    if (!queued.length) { await connection.rollback(); return null; }
    const item = { ...rows[0], ...queued[0] };
    const batch = item.batch;
    const rate = Math.min(100, Math.max(1, Number(batch.leads_per_minute) || 60));
    batch.next_send_at_ms = Date.now() + Math.ceil(60_000 / rate);
    await connection.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), item.batch_id]);
    await connection.execute("UPDATE lms_lead_queue SET status = 'processing' WHERE batch_id = ? AND lead_index = ?",
      [item.batch_id, item.lead_index]);
    await connection.commit();
    return item;
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export async function finishItem(db, item, error, result) {
  return retryDatabaseLock(() => finishItemOnce(db, item, error, result));
}

async function finishItemOnce(db, item, error, result) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ? FOR UPDATE", [item.batch_id]);
    await connection.execute('UPDATE lms_lead_queue SET status = ?, error = ? WHERE batch_id = ? AND lead_index = ?',
      [error ? 'needs_review' : 'done', error ? String(error.message || error).slice(0, 1000) : null, item.batch_id, item.lead_index]);
    if (rows.length) {
      const batch = rows[0].data;
      if (error) { batch.status = 'failed'; batch.error_message = 'Lead delivery needs review before retry: ' + String(error.message || error).slice(0, 400); }
      else if (batch.status === 'processing') {
        const [pending] = await connection.execute("SELECT COUNT(*) AS count FROM lms_lead_queue WHERE batch_id = ? AND status IN ('queued', 'processing')", [item.batch_id]);
        if (!pending[0].count && batch.status === 'processing') { batch.status = 'completed'; batch.completed_at = new Date().toISOString(); }
      }
      await connection.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), item.batch_id]);
    }
    await connection.commit();
  } catch (finishError) { await connection.rollback(); throw finishError; }
  finally { connection.release(); }
}

export async function deferRateLimitedItem(db, item, retryAfterMs) {
  return retryDatabaseLock(() => deferRateLimitedItemOnce(db, item, retryAfterMs));
}

async function deferRateLimitedItemOnce(db, item, retryAfterMs) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ? FOR UPDATE", [item.batch_id]);
    if (rows.length) {
      const batch = rows[0].data;
      batch.next_send_at_ms = Math.max(Number(batch.next_send_at_ms || 0), Date.now() + Math.max(1_000, Number(retryAfterMs) || 10_000));
      await connection.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), item.batch_id]);
    }
    await connection.execute("UPDATE lms_lead_queue SET status = 'queued', error = NULL WHERE batch_id = ? AND lead_index = ?", [item.batch_id, item.lead_index]);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export function applyDeliveryResult(batch, result, leadIndex) {
  applyBatchSafety(batch, result, leadIndex);
}

export async function workQueue({ db, s3, bucket }) {
  const item = await claimNext(db);
  if (!item) return false;
  let result;
  try { result = await processLead({ db, s3, bucket, task: item.task, userId: item.batch.user_id }); }
  catch (error) {
    console.error('Queued lead needs review:', error);
    await finishItem(db, item, error);
    return true;
  }
  if (result.status === 'Cancelled') {
    await retryDatabaseLock(() => db.execute("UPDATE lms_lead_queue SET status = 'queued', error = NULL WHERE batch_id = ? AND lead_index = ?",
      [item.batch_id, item.lead_index]));
  } else if (result.status === 'Rate_Limited') {
    await deferRateLimitedItem(db, item, result.retryAfterMs);
  } else await finishItem(db, item, null, result);
  return true;
}

export async function activateScheduledBatches(db, now = Date.now()) {
  const [rows] = await db.execute("SELECT id, data FROM lms_records WHERE collection = 'upload_batches' AND record_status = 'scheduled' AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.scheduled_at')) <= ? ORDER BY created_at LIMIT 100", [new Date(now).toISOString()]);
  let activated = 0;
  for (const row of rows) {
    if (!row.data.scheduled_at || new Date(row.data.scheduled_at).getTime() > now) continue;
    const [result] = await retryDatabaseLock(() => db.execute("UPDATE lms_records SET data = JSON_SET(data, '$.status', 'processing') WHERE collection = 'upload_batches' AND id = ? AND record_status = 'scheduled'", [row.id]));
    activated += result.affectedRows || 0;
  }
  return activated;
}

export async function controlBatch(db, batchId, action, discussionWith = '', continuePastLimit = false, cancellation = {}) {
  if (!['pause', 'stop', 'continue'].includes(action)) bad('Invalid batch action');
  const connection = await db.getConnection();
  const wasHalted = batchHalted(batchId);
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ? FOR UPDATE", [batchId]);
    if (!rows.length) bad('Batch not found', 404);
    const batch = rows[0].data;
    if (action === 'continue') {
      if (batch.status !== 'paused') bad('Only paused batches can continue', 409);
      if (!continuePastLimit && Number.isInteger(batch.limit_hit_index) && batch.paused_at &&
          new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(batch.paused_at)) ===
          new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())) {
        bad('Daily limit reached. Download remaining leads for tomorrow.', 409);
      }
      const [counts] = await connection.execute('SELECT COUNT(*) AS count FROM lms_lead_queue WHERE batch_id = ?', [batchId]);
      if (batch.execution_mode !== 'browser' && counts[0].count !== Number(batch.total_leads)) bad(`Only ${counts[0].count} of ${batch.total_leads} leads reached the server. Re-upload the file before pushing.`, 409);
      if (batch.safety_pause_reason && !String(discussionWith).trim()) bad('Enter who you discussed the failures with', 400);
      batch.discussion_with = String(discussionWith).trim().slice(0, 120) || batch.discussion_with || null;
      batch.discussed_at = new Date().toISOString();
      if (!batch.consecutive_error_pause_count && /^(?:25|50) leads failed or were duplicates/.test(batch.safety_pause_reason || '')) {
        batch.consecutive_error_pause_count = 1;
      }
      batch.consecutive_fail_count = 0;
      if (continuePastLimit) batch.continue_past_limit = true;
      batch.limit_hit_index = null;
      batch.safety_pause_reason = null;
      batch.error_message = null;
      batch.is_paused = false; batch.status = 'processing';
    } else if (action === 'pause') {
      if (batch.status !== 'processing') bad('Only processing batches can be paused', 409);
      haltBatch(batchId);
      batch.is_paused = true; batch.status = 'paused'; batch.paused_at = new Date().toISOString();
    } else {
      const actor=cancellation.actor;
      if (!actor?.id) bad('Sign in required',403);
      const reason=String(cancellation.reason||'').trim();
      if (cancellation.confirmed!==true || !reason || reason.length>1000) bad('Confirm cancellation and provide a reason (1–1000 characters)');
      if (!['processing', 'paused', 'uploading', 'scheduled'].includes(batch.status)) bad('Batch is already finished', 409);
      haltBatch(batchId);
      batch.is_cancelled = true; batch.is_paused = false; batch.status = 'cancelled';
      batch.completed_at = new Date().toISOString();
      batch.cancelled_at=batch.completed_at;batch.cancelled_by=actor.id;batch.cancelled_by_email=actor.email;
      batch.cancellation_reason=reason;
      await connection.execute("INSERT INTO lms_records(collection,id,data) VALUES('batch_control_audit',?,?)",[randomUUID(),JSON.stringify({batch_id:batchId,action:'cancel',by:actor.id,email:actor.email,at:batch.cancelled_at,reason,scheduled_at:batch.scheduled_at||null})]);
    }
    await connection.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), batchId]);
    await connection.commit();
    if (action === 'continue') unhaltBatch(batchId);
    return { status: batch.status, safety_pause_reason: batch.safety_pause_reason || null };
  } catch (error) { await connection.rollback(); if (!wasHalted) unhaltBatch(batchId); throw error; }
  finally { connection.release(); }
}

export async function recoverQueue(db) {
  const [rows] = await db.query("SELECT DISTINCT batch_id FROM lms_lead_queue WHERE status = 'processing'");
  await db.query("UPDATE lms_lead_queue SET status = 'needs_review', error = 'Server restarted during delivery; check partner and S3 archive before retry' WHERE status = 'processing'");
  for (const { batch_id } of rows) {
    const [batches] = await db.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ?", [batch_id]);
    if (!batches.length) continue;
    const batch = batches[0].data;
    batch.status = 'failed';
    batch.error_message = 'Server restarted during delivery. Review the transaction archive before retrying.';
    await db.execute("UPDATE lms_records SET data = ? WHERE collection = 'upload_batches' AND id = ?", [JSON.stringify(batch), batch_id]);
  }
}
