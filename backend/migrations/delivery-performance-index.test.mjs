import test from 'node:test';
import assert from 'node:assert/strict';
import {addDeliveryPerformanceIndexes} from './delivery-performance-index.mjs';
test('delivery indexes remain online and abort quickly on metadata locks',async()=>{
const sql=[];await addDeliveryPerformanceIndexes({query:async q=>{sql.push(q);return [[]];}});
assert.match(sql[0],/lock_wait_timeout = 2/);
assert.equal(sql.filter(q=>q.startsWith('ALTER')).length,6);
for(const q of sql.filter(q=>q.startsWith('ALTER')))assert.match(q,/ALGORITHM=INPLACE, LOCK=NONE$/);
});
test('existing indexes do not rebuild on a repeated deployment',async()=>{
const sql=[];await addDeliveryPerformanceIndexes({query:async q=>{sql.push(q);return [[{Extra:'VIRTUAL GENERATED'}]];}});
assert.equal(sql.some(q=>q.startsWith('ALTER')),false);
});
