import test from 'node:test';
import assert from 'node:assert/strict';
import { prontoStatus, hasProntoRetry } from './prontoStatus.mjs';

test('accepted and duplicate outcomes have distinct labels and cannot be retried', () => {
  assert.deepEqual(prontoStatus('Success'), { label: 'Primary · Accepted', tone: 'success', retryable: false });
  assert.deepEqual(prontoStatus('Duplicate'), { label: 'Secondary · Already registered', tone: 'duplicate', retryable: false });
  assert.equal(hasProntoRetry([{ status: 'Success' }, { status: 'Duplicate' }]), false);
});
test('only confirmed failure or unattempted results offer a retry', () => {
  assert.equal(hasProntoRetry([{ status: 'Duplicate' }, { status: 'Fail' }]), true);
  assert.equal(hasProntoRetry([{ status: 'Not attempted' }]), true);
  for (const status of ['Needs_Review', 'Processing', 'Rate_Limited', 'unknown']) {
    assert.equal(prontoStatus(status).retryable, false);
    assert.notEqual(prontoStatus(status).tone, 'success');
  }
});

test('distinguishes earlier primary and secondary from a new response', () => {
  assert.equal(prontoStatus('Success', true).label, 'Primary earlier · Already accepted');
  assert.equal(prontoStatus('Fail', true).label, 'Secondary earlier · Failed');
  assert.equal(prontoStatus('Duplicate', true).label, 'Secondary earlier · Already registered');
  assert.equal(prontoStatus('Fail').label, 'Secondary · Not accepted');
  assert.equal(prontoStatus('Fail').tone, 'failed');
});
