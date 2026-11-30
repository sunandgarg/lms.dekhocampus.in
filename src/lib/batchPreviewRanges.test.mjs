import test from 'node:test';
import assert from 'node:assert/strict';
import { batchPreviewRanges } from './batchPreviewRanges.ts';

test('loads all visible results beyond the old 100-row cap', () => {
  const ranges = batchPreviewRanges(false, 0, 10_000);
  assert.equal(ranges.length, 10);
  assert.deepEqual(ranges[0], [0, 999]);
  assert.deepEqual(ranges.at(-1), [9000, 9999]);
});

test('loads only new results, with overlap, and refetches when the view grows', () => {
  assert.deepEqual(batchPreviewRanges(true, 100, 100), []);
  assert.deepEqual(batchPreviewRanges(true, 100, 105), [[80, 104]]);
  assert.deepEqual(batchPreviewRanges(true, 100, 10_000)[0], [80, 1079]);
  assert.deepEqual(batchPreviewRanges(true, 100, 10), []);
  assert.deepEqual(batchPreviewRanges(false, 100, 10), [[0, 9]]);
});
