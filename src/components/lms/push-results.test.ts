import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pushResultHistories, destinationResult } from './delivery-summary.ts';

test('refreshed partner results use submitted IDs even after table selection clears', () => {
 const submitted = ['a','b'];
 const rows = [
  {id:'a', contact:'one', deliveries:[{id:'ba',university_id:'ge',status:'completed',success_count:1}]},
  {id:'a2',contact:'one', deliveries:[]},
  {id:'b',contact:'two', deliveries:[{id:'bb',university_id:'ge',status:'completed',fail_count:1,error_message:'Invalid Source'}]},
  {id:'c',contact:'other', deliveries:[{id:'bc',university_id:'ge',status:'completed',success_count:1}]},
 ];
 const tableSelection = new Set<string>();
 assert.equal(tableSelection.size,0);
 const histories=pushResultHistories(rows,submitted,row=>row.contact);
 assert.equal(histories.length,2);
 assert.deepEqual(histories.map(history=>destinationResult(history,'ge')),['Pushed','Failed']);
 assert.equal(histories[0].length,2);
 assert.equal(pushResultHistories(rows,[],row=>row.contact).length,0);
});
