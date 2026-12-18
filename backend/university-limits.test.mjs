import test from 'node:test';
import assert from 'node:assert/strict';
import { updateUniversityLimits } from './university-limits.mjs';

const id = '11111111-1111-4111-8111-111111111111';

test('saves and reads back the university rate and daily limit', async () => {
  let saved;
  const db = { execute: async (sql, params) => {
    if (sql.startsWith('UPDATE')) { saved = { field: sql.includes('leads_per_5_seconds') ? 'leads_per_5_seconds' : sql.includes('leads_per_minute') ? 'leads_per_minute' : sql.includes('pause_on_consecutive_errors') ? 'pause_on_consecutive_errors' : 'daily_lead_limit', value: sql.includes('JSON_EXTRACT') ? JSON.parse(params[0]) : params[0] }; return [{ affectedRows: 1 }]; }
    if (sql.includes('SELECT data')) return [[{ data: params[0] === 'app_settings' ? { value: '{"admin_locked":false}' } : { id, [saved.field]: saved.value } }]];
    return [[]];
  } };
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'leads_per_minute', value: 35 })).value, 35);
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'leads_per_5_seconds', value: 15 })).value, 15);
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'daily_lead_limit', value: 500 })).value, 500);
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'daily_lead_limit', value: null })).value, null);
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'pause_on_consecutive_errors', value: false })).value, false);
  assert.equal((await updateUniversityLimits(db, { university_id: id, field: 'pause_on_consecutive_errors', value: true })).value, true);
});

test('rejects unrelated university fields and invalid limits', async () => {
  const db = { execute: async () => { throw new Error('Database should not be called'); } };
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'secret_key', value: 'x' }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'leads_per_minute', value: 101 }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'leads_per_5_seconds', value: 0 }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'leads_per_5_seconds', value: 101 }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'daily_lead_limit', value: -1 }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'daily_lead_limit', value: 0 }), { status: 400 });
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'pause_on_consecutive_errors', value: 'false' }), { status: 400 });
});

test('respects the admin rate lock', async () => {
  const db = { execute: async () => [[{ data: { value: '{"admin_locked":true}' } }]] };
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'leads_per_minute', value: 30 }), { status: 403 });
});

test('does not report success if the stored rate reads back differently', async () => {
  const db = { execute: async (sql, params) => {
    if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT data')) return [[{ data: params[0] === 'app_settings' ? { value: '{"admin_locked":false}' } : { id, leads_per_minute: 31 } }]];
    return [[]];
  } };
  await assert.rejects(updateUniversityLimits(db, { university_id: id, field: 'leads_per_minute', value: 50 }), { status: 409 });
});
