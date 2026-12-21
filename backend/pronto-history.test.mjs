import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeProntoHistory, prontoOrigin } from './pronto-history.mjs';

test('earlier acceptance stays primary even after a duplicate from another workflow', () => {
  const history = [
    { data: { university_id: 'u', status: 'Duplicate', api_response: 'Profile Already Exists!!', created_at: '2026-12-21T10:00:00Z' }, batch: { file_name: 'All Leads selection' } },
    { data: { university_id: 'u', status: 'Success', api_response: 'Accepted', created_at: '2026-12-20T10:00:00Z' }, batch: { file_name: 'Generic Push: rule', api_key: 'secret' } },
  ];
  const [result] = summarizeProntoHistory(['u'], history);
  assert.equal(result.status, 'Success');
  assert.equal(result.origin, 'Automation / inbound route');
  assert.equal(result.occurred_at, '2026-12-20T10:00:00Z');
  assert.equal(result.latest_result.status, 'Duplicate');
  assert.equal(JSON.stringify(result).includes('secret'), false);
});
test('failed and unattempted universities keep independent results and known dates', () => {
  const [failed, fresh] = summarizeProntoHistory(['u','v'], [
    { data: { university_id: 'u', status: 'Fail', api_response: 'Invalid course' }, created_at: '2026-12-20T10:00:00Z', batch: { file_name: 'students.csv' } },
  ]);
  assert.equal(failed.status, 'Fail');
  assert.equal(failed.origin, 'Lead Push');
  assert.equal(failed.occurred_at, '2026-12-20T10:00:00Z');
  assert.equal(fresh.status, 'Not attempted');
  assert.equal(fresh.occurred_at, null);
  assert.equal(prontoOrigin({ scheduled_at: '2026-12-20T10:00:00Z' }), 'Scheduled Lead Push');
  assert.equal(prontoOrigin({}), 'Earlier delivery');
});
