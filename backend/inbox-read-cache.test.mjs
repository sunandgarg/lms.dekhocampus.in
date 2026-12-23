import test from 'node:test';
import assert from 'node:assert/strict';
import {inboxRecords} from './inbox-read-cache.mjs';
test('inbox pages cache per user and range; explicit refresh bypasses cache',async()=>{
 let reads=0;const db={execute:async()=>{reads++;return [[{data:{id:'lead',name:'Student'}}]];}};
 const q={table:'inbound_leads',action:'select',select:'*',limit:500,filters:[],order:[]};
 const a={id:'cache-test-a',role:'admin'},b={id:'cache-test-b',role:'admin'};
 await inboxRecords(db,a,q);const initial=reads;
 await inboxRecords(db,a,q);assert.equal(reads,initial);
 await inboxRecords(db,b,q);assert.ok(reads>initial);
 const before=reads;await inboxRecords(db,a,{...q,refresh_cache:true});assert.ok(reads>before);
 const after=reads;await inboxRecords(db,a,{...q,filters:[{field:'created_at',op:'gte',value:'2026-12-23 00:00:00'}]});assert.ok(reads>after);
});
