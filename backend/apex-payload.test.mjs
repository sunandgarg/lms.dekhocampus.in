import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPayload} from './lead-payload.mjs';
const mapping=Object.fromEntries(['name','email','mobile','campus','course'].map((fieldName,i)=>['__field_'+i,JSON.stringify({fieldName,sourceType:'lead_data',sourceKey:fieldName,isRequired:true,sortOrder:i})]));
const lead={name:'Example',email:'example@example.com',mobile:'9876543210',campus:'Configured campus',Campus:'Configured campus',course:'Configured course',specialization:'Unrelated specialization'};
test('configured Meritto payload omits unsolicited specialization and duplicate campus',()=>{
 const {payload}=buildPayload(lead,{apiType:'meritto',columnMapping:mapping,universityDefaults:{specialization:'Old default'}});
 assert.equal(payload.campus,'Configured campus');
 assert.equal(payload.course,'Configured course');
 assert.equal(payload.Campus,undefined);
 assert.equal(payload.specialization,undefined);
});
test('an explicitly configured specialization remains supported',()=>{
 const {payload}=buildPayload(lead,{apiType:'meritto',columnMapping:{...mapping,__field_9:JSON.stringify({fieldName:'specialization',sourceType:'lead_data',sourceKey:'specialization'})}});
 assert.equal(payload.specialization,'Unrelated specialization');
});
