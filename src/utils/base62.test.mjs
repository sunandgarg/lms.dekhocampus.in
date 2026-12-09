import assert from 'node:assert/strict';
import test from 'node:test';
import { formatClicks } from './base62.ts';

test('missing click counts on older short URLs render as zero', () => {
  assert.equal(formatClicks(undefined), '0');
  assert.equal(formatClicks(null), '0');
  assert.equal(formatClicks(1250), '1.3K');
});
