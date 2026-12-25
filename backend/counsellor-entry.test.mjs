import test from 'node:test';
import assert from 'node:assert/strict';
import { counsellorEntry } from './counsellor-entry.mjs';

const user = { id: '11111111-1111-4111-8111-111111111111' };

test('counsellor entry validates contact and destination before database writes', async () => {
  await assert.rejects(counsellorEntry({}, user, { action: 'send', name: 'Student', email: 'bad', mobile: '9876543210', university_ids: [] }), /valid email/);
  await assert.rejects(counsellorEntry({}, user, { action: 'send', name: 'Student', email: 'student@example.com', mobile: '9876543210', university_ids: [] }), /Choose 1 to 10 universities/);
});

test('existing student is reported without exposing another counsellor’s lead ID', async () => {
  const db = { execute: async (sql) => sql.includes("collection = 'inbound_leads'")
    ? [[{ id: '22222222-2222-4222-8222-222222222222', data: { email: 'student@example.com', mobile: '9876543210' } }]]
    : [[{ data: { assigned_to: '33333333-3333-4333-8333-333333333333' } }]] };
  const result = await counsellorEntry(db, user, { action: 'lookup', name: 'Student', email: 'student@example.com', mobile: '9876543210' });
  assert.equal(result.found, true);
  assert.equal(result.lead_id, undefined);
  assert.match(result.status, /admin/);
});

test('an existing email with a different mobile is flagged instead of treated as a new student', async () => {
  const db = { execute: async () => [[{ id: '22222222-2222-4222-8222-222222222222', data: { mobile: '9876543210' } }]] };
  const result = await counsellorEntry(db, user, { action: 'lookup', name: 'Student', email: 'student@example.com', mobile: '9876543211' });
  assert.equal(result.found, true);
  assert.equal(result.lead_id, undefined);
  assert.match(result.status, /different mobile/);
});

test('university results require a lead assigned to the counsellor', async () => {
  const db = { execute: async () => [[{ id: '22222222-2222-4222-8222-222222222222', data: { batch_ids: [] }, work: { assigned_to: '33333333-3333-4333-8333-333333333333' } }]] };
  await assert.rejects(counsellorEntry(db, user, { action: 'results', lead_id: '22222222-2222-4222-8222-222222222222' }), { status: 403 });
});

test('unapproved university is rejected before saving or queuing', async () => {
 const db={execute:async()=>[[]]};
 await assert.rejects(counsellorEntry(db,user,{action:'send',name:'Student',email:'student@example.com',mobile:'9876543210',university_ids:['22222222-2222-4222-8222-222222222222']}),{status:403});
});
test('results retain separate success and failure messages for multiple universities', async () => {
 const ids=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
 const db={execute:async sql=>sql.includes("collection='pronto_contacts'")?[[]]:sql.includes('SELECT l.id')?[[{data:{batch_ids:ids},work:{assigned_to:user.id}}]]:[[...ids.map((id,i)=>({id,data:{university_id:id},university:{name:i?'LPU':'Amity'},attempt:{status:i?'Fail':'Success',api_response:JSON.stringify({message:i?'Invalid course':'Accepted'})}}))]]};
 const result=await counsellorEntry(db,user,{action:'results',lead_id:ids[0],batch_ids:ids});
 assert.equal(result.results.length,2);
 assert.ok(result.results.some(r=>r.status==='Success'&&r.message==='Accepted'));
 assert.ok(result.results.some(r=>r.status==='Fail'&&r.message==='Invalid course'));
});

test('existing partner results are shown before any write, with success preferred over later failure', async () => {
 const uni='22222222-2222-4222-8222-222222222222';
 const db={execute:async (sql, values)=> {
   if(sql.includes("collection = 'app_settings'")) return [[{data:{value:{university_ids:[uni]}}}]];
   if(values?.[0]==='universities') return [[{data:{id:uni,status:'active'}}]];
   if(sql.includes("collection = 'leads'")) return [[{data:{university_id:uni,mobile:'9876543210',status:'Fail',api_response:'Invalid course'}},{data:{university_id:uni,mobile:'9876543210',status:'Success',api_response:'Accepted'}}]];
   throw new Error('Unexpected database write or query');
 }};
 const result=await counsellorEntry(db,user,{action:'send',name:'Student',email:'student@example.com',mobile:'9876543210',university_ids:[uni]});
 assert.equal(result.review_required,true);assert.equal(result.queued,0);assert.equal(result.previous_results[0].status,'Success');assert.equal(result.previous_results[0].message,'Accepted');
});

test('only admins can add links and unsafe URL schemes are rejected', async () => {
 await assert.rejects(counsellorEntry({}, user, {action:'add_link',name:'College',url:'https://example.com'}),{status:403});
 for(const url of ['javascript:alert(1)','https://user:secret@example.com','not-a-url']) await assert.rejects(counsellorEntry({}, {role:'admin'}, {action:'add_link',name:'College',url}));
});

test('Pronto sends store a private contact, never a new inbox lead or counsellor assignment', async () => {
 const uni='22222222-2222-4222-8222-222222222222';
 let privateLead;const writes=[];
 const execute=async(sql,v)=>{
  if(sql.includes('GET_LOCK'))return [[{acquired:1}]];
  if(sql.includes('RELEASE_LOCK'))return [[]];
  if(sql.includes("collection = 'app_settings'"))return [[{data:{value:{university_ids:[uni]}}}]];
  if(v?.[0]==='universities')return [[{data:{id:uni,status:'active',column_mapping:{}}}]];
  if(v?.[0]==='inbound_routing_rules')return [[]];
  if(sql.startsWith('INSERT INTO lms_records')&&sql.includes("'pronto_contacts'")){privateLead=JSON.parse(v[1]);writes.push(sql);return [{affectedRows:1}];}
  if(sql.startsWith('SELECT')&&sql.includes("collection = 'pronto_contacts'"))return privateLead?[[{data:privateLead}]]:[[]];
  if(sql.startsWith('SELECT'))return [[]];
  if(sql.startsWith('INSERT')||sql.startsWith('UPDATE')){writes.push(sql);return [{affectedRows:1}];}
  throw Error(sql);
 };
 const db={execute,getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}})};
 const result=await counsellorEntry(db,user,{action:'send',name:'Aman Sharma',email:'aman@example.org',mobile:'9876543210',university_ids:[uni]});
 assert.equal(result.queued,1);assert.equal(privateLead.connection_name,'Pronto');assert.equal(privateLead.original_inbound_id,null);
 assert.ok(writes.every(sql=>!sql.includes("'inbound_leads'")&&!sql.includes("'counsellor_work'")));
});
