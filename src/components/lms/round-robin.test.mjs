import test from 'node:test';
import assert from 'node:assert/strict';
import {roundRobinAssignments} from './round-robin.mjs';
test('round robin is balanced and assigns each selection once across chunk boundaries',()=>{
 const ids=Array.from({length:305},(_,i)=>'lead-'+i);
 const result=roundRobinAssignments(ids,['p','m','n']);
 assert.deepEqual(result.map(g=>g.leadIds.length),[102,102,101]);
 assert.equal(new Set(result.flatMap(g=>g.leadIds)).size,305);
 assert.deepEqual(result[0].leadIds.slice(0,3),['lead-0','lead-3','lead-6']);
});
test('handles small selections and repeated IDs without duplicate assignments',()=>{
 assert.deepEqual(roundRobinAssignments(['a','a','b'],['p','m','n','p']),[{id:'p',leadIds:['a']},{id:'m',leadIds:['b']},{id:'n',leadIds:[]}]);
 assert.deepEqual(roundRobinAssignments(['a'],[]),[]);
});
