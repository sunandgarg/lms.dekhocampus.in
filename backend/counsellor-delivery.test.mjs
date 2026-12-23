import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryContact,summarizeSheetDeliveries,counsellorDelivery,followUpTargets} from './counsellor-delivery.mjs';
test('alternate details do not replace primary details and require genuine distinct contact',()=>{
 const lead={name:'Student',email:'one@example.org',mobile:'9876543210'};
 const work={alternate_email:'two@example.org',alternate_mobile:'+91 9876543211'};
 assert.deepEqual(deliveryContact(lead,work,'alternate'),{name:'Student',email:'two@example.org',mobile:'9876543211'});
 assert.equal(lead.email,'one@example.org');
 assert.throws(()=>deliveryContact(lead,{alternate_email:lead.email,alternate_mobile:lead.mobile},'alternate'),/match/);
 assert.throws(()=>deliveryContact(lead,{},'alternate'),/valid/);
 assert.throws(()=>deliveryContact(lead,work,'other'),/Choose/);
});
test('accepted alternate and failed primary are tracked separately; duplicate never counts accepted',()=>{
 const rows=[{batch:{university_id:'u',contact_variant:'alternate'},attempt:{status:'Duplicate',api_response:'exists'}},{batch:{university_id:'u',contact_variant:'alternate'},attempt:{status:'Success'}},{batch:{university_id:'u'},attempt:{status:'Fail',api_response:'invalid email'}}];
 const results=summarizeSheetDeliveries(rows);
 assert.equal(results.find(r=>r.variant==='alternate').badge,'Alternate primary');
 assert.equal(results.find(r=>r.variant==='primary').badge,'Details required');
 assert.equal(summarizeSheetDeliveries(rows.slice(0,1))[0].badge,'Already registered');
});
test('another counsellor cannot view or send a student',async()=>{
 const db={execute:async()=>[[{lead:{},work:{assigned_to:'someone-else'}}]]};
 for(const action of ['view','send'])await assert.rejects(counsellorDelivery(db,{id:'me',role:'user'},{action,lead_id:'1'.repeat(36)}),{status:403});
});

test('assigned failure exposes its reason and only its university, rejecting another destination before queueing',async()=>{
 const amity='2'.repeat(36),lpu='3'.repeat(36),person='4'.repeat(36),id='1'.repeat(36);
 const work={assigned_to:person,follow_up_request:'Get alternate details',follow_up_targets:JSON.stringify([{university_id:amity,university:'Amity Noida',reason:'Invalid email'}]),alternate_email:'other@example.org',alternate_mobile:'9876543211'};
 const db={execute:async(sql,args=[])=>{
  if(sql.includes('l.data AS `lead`'))return [[{lead:{name:'Student',email:'one@example.org',mobile:'9876543210',batch_ids:[]},work}]];
  if(args[0]==='universities')return [[{data:{id:amity,name:'Amity Noida',status:'Live'}},{data:{id:lpu,name:'LPU',status:'Live'}}]];
  if(sql.includes("collection = 'app_settings'"))return [[{data:{value:{university_ids:[amity,lpu]}}}]];
  throw new Error('Unexpected query or queue write');
 }};
 const user={id:person,role:'user'};
 const view=await counsellorDelivery(db,user,{action:'view',lead_id:id});
 assert.deepEqual(view.universities.map(u=>u.id),[amity]);assert.equal(view.follow_up_targets[0].reason,'Invalid email');
 await assert.rejects(counsellorDelivery(db,user,{action:'send',lead_id:id,variant:'alternate',university_ids:[lpu]}),/assigned for this follow-up/);
});

test('legacy follow-ups derive failed destinations without including accepted or duplicate history',()=>{
 const history=[{university_id:'a',status:'Fail',message:'Invalid email'}, {university_id:'b',status:'Success'}, {university_id:'c',status:'Duplicate'}];
 assert.deepEqual(followUpTargets({follow_up_request:'Confirm contact'},history).map(r=>[r.university_id,r.reason]),[['a','Invalid email']]);
 assert.deepEqual(followUpTargets({},history),[]);
});
