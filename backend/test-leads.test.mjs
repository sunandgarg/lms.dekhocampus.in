import test from 'node:test';import assert from 'node:assert/strict';
import {isTestLead,markTestLead} from './test-leads.mjs';
import {applyAutomation} from './automation.mjs';import {matchingInboundRules} from './inbound-routing.mjs';
test('explicit test and dummy names are quarantined',()=>{for(const lead of [{name:'Preference Test Do Not Contact'},{name:'test123'},{name:'dummy'},{name:'TEST - Sunand Garg'},{name:'Sg test',email:'sg@test.com'},{full_name:'<test lead: dummy data for full_name>'},{extra_data:{is_test_lead:true}}])assert.ok(isTestLead(lead),JSON.stringify(lead));});
test('genuine students and test words in unrelated fields stay unchanged',()=>{for(const lead of [{name:'Testa Sharma',email:'testa@gmail.com'},{name:'Aman Sharma',email:'aman@example.com'},{name:'Aman',campaign:'integration_test'},{name:'Sunand Garg',email:'sunandgarg@gmail.com'},{name:'Aman',course:'Test preparation'}])assert.equal(isTestLead(lead),false,JSON.stringify(lead));});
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
  for(const email of ['aman@campus.education','aman@campus.example.com'])
    assert.equal(isTestLead({name:'Aman Sharma',email}),false,email);
});


test('six consecutive repeated digits block pushes without blocking five or dispersed digits',()=>{
 for(const mobile of ['9999999999','9999991231','9870000001','+91 999-999-1231'])assert.equal(isTestLead({name:'Aman',mobile}),true,mobile);
 for(const mobile of ['9999912345','9191919191','9919919919','9999913245'])assert.equal(isTestLead({name:'Aman',mobile}),false,mobile);
 assert.equal(isTestLead({PhoneNumber:'1111112345'}),true);
});
test('placeholder names and email usernames use full words rather than substrings',()=>{
 for(const word of ['test','user','guest','admin','unknown','edu','pro','school','college','university','student','study','work','write','learn','tech','my','apply','dunia','dekho','shiskha','name','love','xxx','abc','xyz','ghost','lol','gaming','boy','bro','www','glow','zomb','communication','sss','world','wooden','applicant','exclusive','advocate','null','email']){
  assert.equal(isTestLead({name:word}),true,word);
  assert.equal(isTestLead({name:'Aman Sharma',email:word+'123@gmail.com'}),true,word);
 }
 for(const name of ['Testa Sharma','Priyanka','Prem Kumar','Myra','Brooke','Lovepreet Singh','Shikhar','Aditya'])assert.equal(isTestLead({name,email:name.replaceAll(' ','').toLowerCase()+'@gmail.com'}),false,name);
 assert.equal(isTestLead({name:'Aman Sharma',email:'aman.sharma@gmail.com',campaign:'college test',course:'university studies'}),false);
});


test('six-digit ascending and descending runs are quarantined, but five-digit runs are allowed',async()=>{
 for(const mobile of ['9876543210','1234567890','8812345699','9987654312','+91 98765 43210','9012345988']){
  const lead={name:'Aman Sharma',email:'aman@gmail.com',mobile};
  assert.equal(isTestLead(lead),true,mobile);assert.equal(markTestLead(lead).extra_data.is_test_lead,true);
  const db={execute(){throw Error('Blocked contact must not reach routing');}};
  assert.equal((await applyAutomation(db,lead)).rule,null);assert.deepEqual(await matchingInboundRules(db,lead,{}),[]);
 }
 for(const mobile of ['8812345998','9987653124','9919919919','9999913245','9876503214','+91 23456 99832'])assert.equal(isTestLead({mobile}),false,mobile);
});


test('role and placeholder checks apply independently to names, usernames and domain labels',()=>{
 for(const word of ['mail','chairman','director','admission','admissions','admissionhead','head','principal','dean','registrar','office','helpdesk','noreply','donotreply','college','student','edu']){
  for(const lead of [{name:word,email:'aman@gmail.com'},{name:'Aman Sharma',email:word+'123@gmail.com'},{name:'Aman Sharma',email:'aman@'+word+'.com'}])assert.equal(isTestLead(lead),true,JSON.stringify(lead));
 }
 for(const email of ['aman@college.edu.in','aman@admission-head.org','aman@school123.in','director@outlook.com'])assert.equal(isTestLead({name:'Aman Sharma',email}),true,email);
 for(const email of ['aman@gmail.com','aman@hotmail.com','aman@outlook.com','aman@yahoo.com','aman@icloud.com','lovepreet@gmail.com','shikhar@gmail.com'])assert.equal(isTestLead({name:'Aman Sharma',email}),false,email);
 assert.equal(isTestLead({name:'Admission Head',email:'aman@gmail.com'}),true);
});


test('admin-designated contact is quarantined by either email or normalized mobile',async()=>{
 const contacts=[{email:' VIVRANA87@GMAIL.COM ',mobile:'9810234876'},
  {email:'aman@gmail.com',mobile:'9557773397'},
  {EmailAddress:'vivrana87@gmail.com'},
  {PhoneNumber:'+91 95577 73397'}, {mobile:'09557773397'}];
 for(const contact of contacts){
  const lead={name:'Aman Sharma',...contact};
  assert.equal(isTestLead(lead),true);
  assert.equal(markTestLead(lead).extra_data.is_test_lead,true);
  assert.match(markTestLead(lead).extra_data.test_lead_reason,/admin-designated/);
  const db={execute(){throw Error('Blocked contact must not reach routing');}};
  assert.equal((await applyAutomation(db,lead)).rule,null);
  assert.deepEqual(await matchingInboundRules(db,lead,{}),[]);
 }
 assert.equal(isTestLead({name:'Vivek',email:'vivrana88@gmail.com',mobile:'9557773398'}),false);
});

test('generated Student fallback does not classify genuine original names as test',()=>{
 for(const original_name of ['زياد.','🌷','']){
  const lead={name:'Student',email:'aman@gmail.com',mobile:'7380535372',extra_data:{original_name}};
  assert.equal(isTestLead(lead),false);
 }
 assert.equal(isTestLead({name:'Student',email:'aman@gmail.com'}),true);
 assert.equal(isTestLead({name:'Student',extra_data:{original_name:'dummy'}}),true);
});
test('repeated marking preserves the exact original test reason',()=>{
 const once=markTestLead({name:'Aman',mobile:'9999991234'});
 assert.match(once.extra_data.test_lead_reason,/six or more identical/);
 assert.equal(markTestLead(once).extra_data.test_lead_reason,once.extra_data.test_lead_reason);
});
