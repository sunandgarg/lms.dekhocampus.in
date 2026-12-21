import test from 'node:test';
import assert from 'node:assert/strict';
import {matchingSelection,selectMatching,togglePageSelection} from './lead-selection.mjs';
const range=[{id:'in-date-1'},{id:'in-date-2'}];
test('changing date filters excludes earlier selected leads immediately',()=>{
  assert.deepEqual([...matchingSelection(new Set(['outside-date','in-date-1']),range)],['in-date-1']);
});
test('select all matching replaces old selections with only filtered rows',()=>{
  assert.deepEqual([...selectMatching(range)],['in-date-1','in-date-2']);
});
test('page selection excludes stale selections and preserves other matching pages',()=>{
  assert.deepEqual([...togglePageSelection(new Set(['outside-date','in-date-2']),range,[range[0]])],['in-date-2','in-date-1']);
  assert.deepEqual([...togglePageSelection(new Set(['in-date-1','in-date-2']),range,[range[0]])],['in-date-2']);
});
test('no matches means no selected leads for bulk actions',()=>{
  assert.equal(matchingSelection(new Set(['outside-date']),[]).size,0);
});
