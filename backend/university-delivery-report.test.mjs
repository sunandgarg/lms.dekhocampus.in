import test from 'node:test';
import assert from 'node:assert/strict';
import { reportRange, universityDeliveryReport, universityDeliveryCsv, shortPartnerReason } from './university-delivery-report.mjs';

test('report dates include the complete selected India day', () => {
  assert.deepEqual(reportRange('2026-11-23', '2026-11-23'),
    ['2026-11-22 18:30:00.000', '2026-11-23 18:30:00.000']);
  assert.throws(() => reportRange('2026-02-30', '2026-03-01'), /valid report date/);
  assert.throws(() => reportRange('2026-11-24', '2026-11-23'), /date range/);
});

test('date range worklist includes only actionable attempts and masks team contacts', async () => {
  const db = { execute: async () => [[
    { id: 'attempt-1', created_at: new Date('2026-11-23T03:30:00Z'), university: 'LPU', data: {
      id: 'attempt-1', name: 'Sam', email: 'sam@example.com', mobile: '9876543210', status: 'Fail',
      api_response: '{"message":"State name did not matched."}', retry_count: 3, batch_id: 'batch-1',
    } },
    { id: 'attempt-2', created_at: new Date('2026-11-23T03:31:00Z'), university: 'LPU', data: {
      name: 'Alex', status: 'Success', api_response: 'Accepted', batch_id: 'batch-2',
    } },
  ]] };
  const rows = [];
  for await (const line of universityDeliveryCsv(db, { from: '2026-11-23', to: '2026-11-23', masked: true, actionOnly: true })) rows.push(line);
  assert.equal(rows.length, 2);
  assert.match(rows[1], /State name did not matched/);
  assert.match(rows[1], /s\*{6}m@example.com/);
  assert.doesNotMatch(rows[1], /9876543210|Alex/);
  assert.equal(shortPartnerReason('{"message":"Invalid city"}'), 'Invalid city');
  assert.equal(shortPartnerReason('=SUM(1,1)'), '=SUM(1,1)');
});

test('failed and duplicate download excludes successful and pending university attempts', async () => {
  const db = { execute: async () => [[
    ...['Fail', 'Duplicate', 'Success', 'pending'].map((status, index) => ({
      id: `attempt-${index}`, created_at: new Date('2026-11-23T03:30:00Z'), university: 'LPU',
      data: { status, email: 'sam@example.com', api_response: status === 'Fail' ? '{"message":"Invalid state"}' : '' },
    })),
  ]] };
  const rows = [];
  for await (const line of universityDeliveryCsv(db, { from: '2026-11-23', to: '2026-11-23', reviewOnly: true })) rows.push(line);
  assert.equal(rows.length, 3);
  assert.match(rows[1], /Invalid state|Fix and retry/);
  assert.match(rows[2], /Duplicate.*Review duplicate/);
  assert.doesNotMatch(rows.join(''), /Success|pending/);
});

test('report returns aggregate counts without lead contact fields', async () => {
  let parameters;
  const db = { execute: async (_sql, values) => {
    parameters = values;
    return [[{ university: 'Amity Noida', university_id: 'id', total: 30,
      success: 10, duplicate: 10, failed: 10 }]];
  } };
  const report = await universityDeliveryReport(db, { from: '2026-11-23', to: '2026-11-23' });
  assert.deepEqual(parameters, ['2026-11-22 18:30:00.000', '2026-11-23 18:30:00.000']);
  assert.deepEqual(report.rows[0], { university: 'Amity Noida', university_id: 'id', total: 30,
    success: 10, duplicate: 10, failed: 10, pending: 0 });
});
