import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryContact,summarizeSheetDeliveries,counsellorDelivery} from './counsellor-delivery.mjs';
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
