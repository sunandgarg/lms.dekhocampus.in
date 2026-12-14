import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLeadName } from './lead-name.mjs';

test('lead names keep letters and retain the received value', () => {
  assert.deepEqual(cleanLeadName('  Ésha_123  Kumar! '), { name: 'Esha Kumar', originalName: 'Ésha_123  Kumar!' });
  assert.deepEqual(cleanLeadName('123-45'), { name: 'Student', originalName: '123-45' });
});
