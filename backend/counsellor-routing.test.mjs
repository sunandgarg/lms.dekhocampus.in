import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseRouting,routingSettings,runCounsellorRouting} from './counsellor-routing.mjs';
const a='a'.repeat(36),b='b'.repeat(36),u='c'.repeat(36);
test('round robin skips disabled users and failed-only waits for a failure',()=>{
 const config={mode:'round_robin',priority:'failed_only',users:[a,b],turn:0};
 assert.equal(chooseRouting(config,[],[],[a,b]),null);
 assert.equal(chooseRouting(config,[{}],[],[a,b]),a);
 assert.equal(chooseRouting({...config,turn:1},[{}],[],[a,b]),b);
 assert.equal(chooseRouting({...config,turn:1},[{}],[],[a]),a);
 assert.equal(chooseRouting(config,[{}],[],[]),null);
});
test('university rules choose one explicit eligible owner and leave others unassigned',()=>{
 const c={mode:'university',priority:'newest',rules:[{university_id:u,user_id:b}]};
 assert.equal(chooseRouting(c,[],[u],[b]),b);
 assert.equal(chooseRouting(c,[],[],[b]),null);
 assert.equal(chooseRouting(c,[],[u],[a]),null);
});
test('non-admin cannot read or change rules',async()=>{
 await assert.rejects(routingSettings({execute(){throw Error('must not query');}},{role:'user'}),{status:403});
});
test('paused worker commits without scanning or assigning leads',async()=>{
 const calls=[];const connection={beginTransaction:async()=>{},execute:async sql=>{calls.push(sql);return [[{data:{enabled:false}}]];},commit:async()=>calls.push('commit'),rollback:async()=>{},release:()=>calls.push('release')};
 await runCounsellorRouting({getConnection:async()=>connection});assert.equal(calls.length,3);assert.equal(calls[1],'commit');assert.equal(calls[2],'release');
});
test('worker rolls back failed scan and releases connection',async()=>{
 let rolled=false,released=false;const connection={beginTransaction:async()=>{},execute:async()=>{throw Error('database unavailable');},rollback:async()=>{rolled=true;},release:()=>{released=true;}};
 await assert.rejects(runCounsellorRouting({getConnection:async()=>connection}),/database unavailable/);assert.ok(rolled&&released);
});
test('new lead assignment uses merge patch and writes attribution without replacing remarks',async()=>{
 const written=[];let workReads=0;const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},execute:async(sql,params)=>{
 if(sql.includes("collection='counsellor_routing'")&&sql.startsWith('SELECT'))return [[{data:{enabled:true,mode:'round_robin',priority:'newest',users:[a],rules:[],include_existing:true,saved_by:b,saved_email:'admin@example.org'}}]];
 if(sql.includes('SELECT DISTINCT u.id'))return [[{id:a}]];
 if(sql.includes('SELECT l.id,l.data'))return [[{id:u,data:{name:'Student',email:'student@example.org',mobile:'9876543210'}}]];
 if(sql.includes("SELECT data FROM lms_records WHERE collection='counsellor_work'")){workReads++;return [[{data:{remark_1:'Keep me',alternate_email:'alternate@example.org'}}]];}
 if(sql.startsWith('SELECT'))return [[]];written.push({sql,params});return [{}];}};
 await runCounsellorRouting({getConnection:async()=>connection});assert.equal(workReads,1);
 const write=written.find(x=>x.sql.includes("VALUES('counsellor_work',"));assert.match(write.sql,/JSON_MERGE_PATCH/);const patch=JSON.parse(write.params[1]);assert.equal(patch.assigned_to,a);assert.equal(patch.remark_1,undefined);assert.equal(patch.alternate_email,undefined);
 assert.ok(written.some(x=>x.sql.includes('counsellor_work_audit')));
});
