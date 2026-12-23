import test from 'node:test';
import assert from 'node:assert/strict';
import { dateError, indiaToday, reportRange } from './counsellor-dates.ts';

test('Today changes at Indian midnight even in a different browser time zone', () => {
  assert.equal(indiaToday(Date.parse('2026-12-31T18:29:59.999Z')), '2026-12-31');
  const today = indiaToday(Date.parse('2026-12-31T18:30:00.000Z'));
  assert.deepEqual(reportRange('Today', today), { from: '2027-01-01', to: '2027-01-01' });
  assert.deepEqual(reportRange('Yesterday', today), { from: '2026-12-31', to: '2026-12-31' });
});

test('Last 7 days includes today and the previous six calendar dates', () => {
  assert.deepEqual(reportRange('Last 7 days', '2024-03-03'), { from: '2024-02-26', to: '2024-03-03' });
  assert.deepEqual(reportRange('Last 7 days', '2027-01-01'), { from: '2026-12-26', to: '2027-01-01' });
});

test('Custom allows a single date and rejects missing, reversed, invalid and future dates', () => {
  const today = '2026-12-23';
  const single = { from: '2026-12-01', to: '2026-12-01' };
  assert.equal(dateError(single, today), '');
  assert.deepEqual(reportRange(single, today), single);
  for (const range of [{ from: '', to: today }, { from: today, to: single.to }, { from: '2026-02-29', to: today },
    { from: today, to: '2026-12-24' }]) assert.ok(dateError(range, today));
  assert.equal(reportRange('Current totals', today), null);
});
