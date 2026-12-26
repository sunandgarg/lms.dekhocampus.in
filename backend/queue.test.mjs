import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activateScheduledBatches, applyDeliveryResult, claimNext, controlBatch, deferRateLimitedItem, sealQueue } from './queue.mjs';

test('50 consecutive failed or duplicate results pause a batch; a success resets the streak', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, is_paused: false };
  for (let index = 0; index < 49; index++) applyDeliveryResult(batch, { status: 'Fail' });
  assert.equal(batch.status, 'processing');
  applyDeliveryResult(batch, { status: 'Success' });
  assert.equal(batch.consecutive_fail_count, 0);
  for (let index = 0; index < 49; index++) applyDeliveryResult(batch, { status: index % 2 ? 'Duplicate' : 'Fail' });
  assert.equal(batch.status, 'processing');
  applyDeliveryResult(batch, { status: 'Duplicate' });
  assert.equal(batch.status, 'paused');
  assert.equal(batch.is_paused, true);
  assert.match(batch.safety_pause_reason, /50 leads failed or were duplicates consecutively/);
});

test('continuing after 50 warns again at 50, then lets remaining failures proceed', async () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, execution_mode: 'browser', total_leads: 200 };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 0 }]] : sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  for (let i = 0; i < 50; i++) applyDeliveryResult(batch, { status: 'Duplicate' });
  assert.equal(batch.consecutive_error_pause_count, 1);
  await controlBatch({ getConnection: async () => connection }, 'batch-1', 'continue', 'Manager');
  for (let i = 0; i < 49; i++) applyDeliveryResult(batch, { status: 'Fail' });
  assert.equal(batch.status, 'processing');
  applyDeliveryResult(batch, { status: 'Fail' });
  assert.equal(batch.status, 'paused');
  assert.equal(batch.consecutive_error_pause_count, 2);
  assert.match(batch.safety_pause_reason, /^50 leads/);
  await controlBatch({ getConnection: async () => connection }, 'batch-1', 'continue', 'Manager');
  for (let i = 0; i < 75; i++) applyDeliveryResult(batch, { status: 'Duplicate' });
  assert.equal(batch.status, 'processing');
});

test('a university can disable the 50-result pause without disabling daily-limit pauses', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: false, processed_count: 40 };
  for (let index = 0; index < 30; index++) applyDeliveryResult(batch, { status: index % 2 ? 'Duplicate' : 'Fail' }, index);
  assert.equal(batch.status, 'processing');
  assert.equal(batch.consecutive_fail_count, 30);
  applyDeliveryResult(batch, { status: 'DLL_Blocked', response: 'Daily lead limit reached' }, 40);
  assert.equal(batch.status, 'paused');
  assert.equal(batch.limit_hit_index, 40);
});

test('a failed partner response gives All Leads a readable reason', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, consecutive_fail_count: 0 };
  applyDeliveryResult(batch, { status: 'Fail', response: '{"status":"Fail","message":"Invalid Source"}' });
  assert.equal(batch.error_message, 'Partner rejected lead: Invalid Source');
});

test('success breaks a duplicate streak', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true };
  for (let index = 0; index < 49; index++) applyDeliveryResult(batch, { status: 'Duplicate' });
  applyDeliveryResult(batch, { status: 'Success' });
  assert.equal(batch.consecutive_fail_count, 0);
  applyDeliveryResult(batch, { status: 'Duplicate' });
  assert.equal(batch.status, 'processing');
  assert.equal(batch.consecutive_fail_count, 1);
});

test('the first daily-limit response pauses and remembers its lead for tomorrow', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, processed_count: 11 };
  applyDeliveryResult(batch, { status: 'Fail', response: '{"message":"Daily limit exhausted"}' }, 10);
  assert.equal(batch.status, 'paused');
  assert.equal(batch.limit_hit_index, 10);
  assert.match(batch.safety_pause_reason, /Daily limit/);
  assert.match(batch.safety_pause_reason, /University API/);
});

test('a short partner rate limit does not pause or consume the failure streak', () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, processed_count: 20, consecutive_fail_count: 49 };
  applyDeliveryResult(batch, { status: 'Rate_Limited', httpStatus: 429, response: 'Rate limit: 15 in 5 sec' }, 20);
  assert.equal(batch.status, 'processing');
  assert.equal(batch.limit_hit_index, undefined);
  assert.equal(batch.consecutive_fail_count, 49);
});

test('rate-limited queue lead is requeued after a partner cooldown', async () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, next_send_at_ms: 0 };
  const updates = [];
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      if (sql.startsWith('SELECT')) return [[{ data: batch }]];
      updates.push({ sql, params });
      return [[]];
    } };
  const before = Date.now();
  await deferRateLimitedItem({ getConnection: async () => connection }, { batch_id: 'batch-1', lead_index: 7 }, 6_000);
  assert.ok(batch.next_send_at_ms >= before + 6_000);
  assert.ok(updates.some(({ sql, params }) => sql.includes('UPDATE lms_lead_queue') && params[1] === 7));
});

test('safety pause requires a discussion name before continuing', async () => {
  const batch = { status: 'paused', is_paused: true, safety_pause_reason: '50 leads failed or were duplicates', consecutive_fail_count: 50, total_leads: 1 };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {},
    release: () => {}, execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 1 }]] : sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  const db = { getConnection: async () => connection };
  await assert.rejects(controlBatch(db, 'batch-1', 'continue'), /discussed/);
  await controlBatch(db, 'batch-1', 'continue', 'Operations manager');
  assert.equal(batch.status, 'processing');
  assert.equal(batch.safety_pause_reason, null);
  assert.equal(batch.consecutive_fail_count, 0);
  assert.equal(batch.consecutive_error_pause_count, 1);
  assert.equal(batch.discussion_with, 'Operations manager');
});

test('daily-limit pause cannot be resumed on the same day', async () => {
  const batch = { status: 'paused', is_paused: true, limit_hit_index: 5, paused_at: new Date().toISOString() };
  const connection = { beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    execute: async () => [[{ data: batch }]] };
  await assert.rejects(controlBatch({ getConnection: async () => connection }, 'batch-1', 'continue', 'Manager'), /Daily limit reached/);
});

test('an explicit daily-limit override resumes the batch and keeps the 50-failure guard', async () => {
  const batch = { status: 'paused', pause_on_consecutive_errors: true, is_paused: true, limit_hit_index: 5,
    paused_at: new Date().toISOString(), safety_pause_reason: 'Daily limit reached', total_leads: 10 };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 10 }]] : sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  await controlBatch({ getConnection: async () => connection }, 'batch-1', 'continue', 'Manager', true);
  assert.equal(batch.status, 'processing');
  assert.equal(batch.continue_past_limit, true);
  for (let i = 0; i < 49; i++) applyDeliveryResult(batch, { status: 'DLL_Blocked', response: 'Daily limit reached' }, i);
  assert.equal(batch.status, 'processing');
  applyDeliveryResult(batch, { status: 'DLL_Blocked', response: 'Daily limit reached' }, 49);
  assert.equal(batch.status, 'paused');
});

test('a partially uploaded batch cannot resume and silently drop unsaved leads', async () => {
  const batch = { status: 'paused', is_paused: true, total_leads: 2010 };
  const connection = { beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 920 }]] : [[{ data: batch }]] };
  await assert.rejects(controlBatch({ getConnection: async () => connection }, 'batch-1', 'continue'), /920 of 2010/);
  assert.equal(batch.status, 'paused');
});

test('a paused browser batch resumes without a server queue', async () => {
  const batch = { status: 'paused', is_paused: true, execution_mode: 'browser', total_leads: 100, processed_count: 50 };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 0 }]] : sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  await controlBatch({ getConnection: async () => connection }, 'batch-browser', 'continue');
  assert.equal(batch.status, 'processing');
  assert.equal(batch.is_paused, false);
});

test('sealed future batches stay scheduled until the server activates them', async () => {
  const batch = { status: 'uploading', total_leads: 1, scheduled_at: new Date(Date.now() + 60_000).toISOString() };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql) => sql.includes('COUNT(*)') ? [[{ count: 1 }]] : sql.startsWith('SELECT') ? [[{ data: batch }]] : [[]] };
  const result = await sealQueue({ getConnection: async () => connection }, 'batch-1');
  assert.equal(result.status, 'scheduled');
  const db = { execute: async (sql) => sql.startsWith('SELECT') ? [[{ id: 'batch-1', data: batch }]] : [{ affectedRows: 1 }] };
  assert.equal(await activateScheduledBatches(db, Date.now()), 0);
  assert.equal(await activateScheduledBatches(db, Date.now() + 120_000), 1);
});

test('queue claim reserves the next send according to the batch rate', async () => {
  const batch = { status: 'processing', pause_on_consecutive_errors: true, leads_per_minute: 30 };
  const item = { batch_id: 'batch-1', batch };
  let saved;
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async () => [[item]], execute: async (sql, params) => {
      if (sql.startsWith('SELECT lead_index')) return [[{ lead_index: 0, task: {} }]];
      if (sql.startsWith('UPDATE lms_records')) saved = JSON.parse(params[0]);
      return [[]];
    } };
  const before = Date.now();
  await claimNext({ getConnection: async () => connection });
  assert.ok(saved.next_send_at_ms >= before + 2000);
  assert.ok(saved.next_send_at_ms <= Date.now() + 2000);
});

test('queue claim respects the selected 1–5 simultaneous requests and leaves no extra request past the 50-result pause', async () => {
  const connection = { beginTransaction: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql) => {
      assert.match(sql, /push_concurrency/);
      assert.match(sql, /LEAST\(5, GREATEST\(1/);
      assert.match(sql, /50\s+- .*consecutive_fail_count/s);
      assert.match(sql, /pause_on_consecutive_errors/);
      return [[]];
    } };
  assert.equal(await claimNext({ getConnection: async () => connection }), null);
});

for (const role of ['user', 'admin']) test(`scheduled cancellation by ${role} requires confirmation and reason and records actor`, async () => {
  const batch = { status: 'scheduled', scheduled_at: '2027-01-01T10:00:00Z' };
  const writes=[];
  const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql,params)=>{if(sql.startsWith('SELECT'))return [[{data:batch}]];writes.push({sql,params});return [[]];}};
  const db={getConnection:async()=>connection};
  const actor={id:'actor-1',role,email:'operator@example.com'};
  await assert.rejects(controlBatch(db,'cancel-test','stop','',false,{actor,reason:'Mistake'}), /Confirm cancellation/);
  await assert.rejects(controlBatch(db,'cancel-test','stop','',false,{actor,reason:'  ',confirmed:true}), /provide a reason/);
  assert.equal(writes.length,0);
  await controlBatch(db,'cancel-test','stop','',false,{actor,reason:'Wrong scheduled date',confirmed:true});
  assert.equal(batch.status,'cancelled');
  assert.equal(batch.cancelled_by,'actor-1');
  assert.equal(batch.cancelled_by_email,'operator@example.com');
  assert.ok(Number.isFinite(Date.parse(batch.cancelled_at)));
  const audit=JSON.parse(writes.find(w=>w.sql.includes('batch_control_audit')).params[1]);
  assert.equal(audit.reason,'Wrong scheduled date');
  assert.equal(audit.by,'actor-1');
  assert.equal(audit.at,batch.cancelled_at);
  assert.equal(audit.scheduled_at,'2027-01-01T10:00:00Z');
});


test('consecutive pause defaults off and ignores any length streak until explicitly enabled', () => {
 for(const setting of [undefined,false]) {
  const batch={status:'processing',pause_on_consecutive_errors:setting};
  for(let i=0;i<150;i++) applyDeliveryResult(batch,{status:i%2?'Duplicate':'Fail'});
  assert.equal(batch.status,'processing');
  applyDeliveryResult(batch,{status:'DLL_Blocked',response:'Daily limit reached'},150);
  assert.equal(batch.status,'paused');
 }
});
