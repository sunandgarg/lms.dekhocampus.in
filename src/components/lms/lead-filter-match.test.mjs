import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesChoice, matchesStatus } from './lead-filter-match.mjs';

test('missing values and exact selections filter independently', () => {
  assert.equal(matchesChoice('', '__missing__'), true);
  assert.equal(matchesChoice('-', '__missing__'), true);
  assert.equal(matchesChoice('Delhi', '__missing__'), false);
  assert.equal(matchesChoice('Delhi', 'Delhi'), true);
  assert.equal(matchesChoice('Noida', 'Delhi'), false);
});

test('inbox only excludes already delivered leads', () => {
  assert.equal(matchesStatus('Received', [], 'Received'), true);
  assert.equal(matchesStatus('Received', ['Pushed'], 'Received'), false);
  assert.equal(matchesStatus('Received', ['Pushed'], 'Inbox only'), false);
  assert.equal(matchesStatus('Received', ['Failed'], 'Any delivery'), true);
  assert.equal(matchesStatus('Received', ['Failed'], 'Failed'), true);
});
