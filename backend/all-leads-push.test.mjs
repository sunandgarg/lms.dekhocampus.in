import test from 'node:test';
import assert from 'node:assert/strict';
import { destinationDecision, queueSelectedLeads } from './all-leads-push.mjs';

const university = '7c94e1dd-c102-48cc-894b-c72e147c6a53';
const lead = '303670cf-d907-4d52-afb7-876935cb2a3a';

test('accepted and duplicate partner results cannot be sent again', () => {
  for (const status of ['Success', 'Duplicate']) {
    assert.equal(destinationDecision([], [{ university_id: university, status }], university), 'already_delivered');
  }
  assert.equal(destinationDecision([{ university_id: university, status: 'processing' }], [], university), 'in_progress_or_review');
  assert.equal(destinationDecision([], [{ university_id: university, status: 'Needs_Review' }], university), 'in_progress_or_review');
});

test('a failed result remains eligible with no manual retry cap', () => {
  assert.equal(destinationDecision([{ university_id: university, status: 'completed' }],
    [{ university_id: university, status: 'Fail', retry_count: 200 }], university), 'queue');
});

test('selection validation rejects oversized and malformed requests before reading the database', async () => {
  await assert.rejects(queueSelectedLeads({}, { id: lead }, {
    lead_ids: Array.from({ length: 101 }, (_, index) => `${index}`), university_ids: [university],
  }), /Choose up to 100 leads/);
  await assert.rejects(queueSelectedLeads({}, { id: lead }, { lead_ids: ['bad'], university_ids: [university] }),
    /Choose up to 100 leads/);
});

test('selected push skips a contact already accepted from another batch', async () => {
  const person = { id: lead, name: 'Student', email: 'student@example.com', mobile: '+91 9876543210', batch_ids: [] };
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, values) => {
      if (sql.includes('FOR UPDATE')) return [[{ data: person }]];
      if (sql.includes("collection = 'inbound_leads' AND record_email")) return [[{ data: person }]];
      if (sql.includes("collection = 'leads'")) return [[{ data: { university_id: university,
        mobile: '9876543210', status: 'Success' } }]];
      if (values[0] === 'inbound_routing_rules') return [[]];
      if (sql.startsWith('UPDATE lms_records')) return [{ affectedRows: 1 }];
      throw new Error('An accepted contact must not be queued');
    } };
  const db = { getConnection: async () => connection,
    execute: async (sql, values) => values[0] === 'universities'
      ? [[{ data: { id: university, column_mapping: {} } }]] : (() => { throw new Error(sql); })() };
  const result = await queueSelectedLeads(db, { id: lead }, { lead_ids: [lead], university_ids: [university] });
  assert.equal(result.already_delivered, 1);
  assert.equal(result.queued, 0);
});
