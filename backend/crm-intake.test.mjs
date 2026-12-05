import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crmIntake, intakeIdentity } from './crm-intake.mjs';

test('CRM inbox matches both contact fields across common formatting differences', () => {
  const original = intakeIdentity({ email: ' Student@example.test ', mobile: '+91 98765 43210' });
  assert.deepEqual(original, intakeIdentity({ email: 'student@example.test', mobile: '09876543210' }));
  assert.notEqual(original.id, intakeIdentity({ email: 'other@example.test', mobile: original.mobile }).id);
  assert.notEqual(original.id, intakeIdentity({ email: original.email, mobile: '9876543211' }).id);
  assert.equal(intakeIdentity({ mobile: '123', email: 'invalid' }), null);
});

test('CRM inbox rejects invalid or oversized selections before touching the database', async () => {
  const id = 'a0000000-0000-4000-8000-000000000001';
  await assert.rejects(crmIntake(null, null, { action: 'import', ids: ['bad'] }), { status: 400 });
  await assert.rejects(crmIntake(null, null, { action: 'import', ids: Array(26).fill(id) }), { status: 400 });
  await assert.rejects(crmIntake(null, null, { action: 'list', page: -1 }), { status: 400 });
});
