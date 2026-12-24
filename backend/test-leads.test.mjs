import test from 'node:test';import assert from 'node:assert/strict';
import {isTestLead,markTestLead} from './test-leads.mjs';
import {applyAutomation} from './automation.mjs';import {matchingInboundRules} from './inbound-routing.mjs';
test('explicit test and dummy names are quarantined',()=>{for(const lead of [{name:'Preference Test Do Not Contact'},{name:'test123'},{name:'dummy'},{name:'TEST - Sunand Garg'},{name:'Sg test',email:'sg@test.com'},{full_name:'<test lead: dummy data for full_name>'},{extra_data:{is_test_lead:true}}])assert.ok(isTestLead(lead),JSON.stringify(lead));});
test('genuine students and test words in unrelated fields stay unchanged',()=>{for(const lead of [{name:'Testa Sharma',email:'testa@gmail.com'},{name:'Aman Sharma',email:'aman@example.com'},{name:'Student',campaign:'integration_test'},{name:'Sunand Garg',email:'sunandgarg@gmail.com'},{name:'Aman',course:'Test preparation'}])assert.equal(isTestLead(lead),false,JSON.stringify(lead));});
test('marking preserves original details and reasons',()=>{const lead={name:'dummy',email:'x@y.com',extra_data:{original_name:'dummy',other:'value'}};const marked=markTestLead(lead);assert.equal(marked.email,lead.email);assert.equal(marked.extra_data.other,'value');assert.equal(marked.extra_data.is_test_lead,true);assert.ok(marked.extra_data.test_lead_reason);assert.equal(lead.extra_data.is_test_lead,undefined);});
test('test leads cannot match automation and do not query rules',async()=>{const db={execute(){throw Error('must not query');}};assert.equal((await applyAutomation(db,{name:'test'})).rule,null);assert.deepEqual(await matchingInboundRules(db,{name:'dummy'},{}),[]);});

test('raw batch archives detect queued or processed test records', async () => {
  const {batchContainsTestLeads}=await import('./test-leads.mjs');
  assert.equal(await batchContainsTestLeads({execute:async sql=>[sql.includes('lms_lead_queue')?[{value:{leadData:{name:'dummy'}}}]:[]]},'batch'),true);
  assert.equal(await batchContainsTestLeads({execute:async()=>[[{value:{name:'Aman Sharma'}}]]},'batch'),false);
});


test('.edu suffix quarantines email aliases irrespective of case or surrounding whitespace', async () => {
  for (const lead of [{name:'Aman Sharma',email:'aman@college.edu'},
    {name:'Aman Sharma',EmailAddress:' AMAN@COLLEGE.EDU '}]) {
    assert.equal(isTestLead(lead),true);
    assert.equal(markTestLead(lead).extra_data.is_test_lead,true);
    const db={execute(){throw Error('Test lead must not query automation');}};
    assert.equal((await applyAutomation(db,lead)).rule,null);
    assert.deepEqual(await matchingInboundRules(db,lead,{}),[]);
  }
  for(const email of ['aman@college.edu.in','aman@college.education','aman.edu@gmail.com','aman@college.edu.example.com'])
    assert.equal(isTestLead({name:'Aman Sharma',email}),false,email);
});
