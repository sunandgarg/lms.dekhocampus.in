import test from 'node:test';import assert from 'node:assert/strict';
import {applyLeadDefaults} from './lead-defaults.mjs';import {buildPayload} from './lead-payload.mjs';
const csv={name:'Dekhocampus',email:'Dekhocampus@Dekhocampus.com',mobile:'8787871898',state:'Delhi',city:'New Delhi',Campus:'Ahmedabad',Course:'UG',Specialization:'B.Design (Hons.) Fashion Design & Technology'};
const defaults={campus:'12th Standard / Diploma',Course:'Faculty of Computer',Specialisation:'Old specialization'};
test('CSV values win over default case and spelling aliases',()=>{
 const row=applyLeadDefaults(csv,defaults);assert.equal(row.Campus,'Ahmedabad');assert.equal(row.campus,undefined);assert.equal(row.Course,'UG');assert.equal(row.Specialisation,undefined);assert.equal(csv.campus,undefined);
});
test('defaults fill truly empty fields but never supply a shared email',()=>{
 assert.deepEqual(applyLeadDefaults({Campus:' ',email:''},{campus:'Ahmedabad',email:'shared@example.com'}),{Campus:' ',email:'',campus:'Ahmedabad'});
});
test('UID payload uses uploaded campus and course with saved defaults present',()=>{
 const field=n=>JSON.stringify({fieldName:n,sourceType:'lead_data'});
 for(const lead of [csv,applyLeadDefaults(csv,defaults)]){
 const {payload}=buildPayload(lead,{apiType:'nopaperforms',columnMapping:{__field_campus:field('Campus'),__field_course:field('Course'),__field_specialization:field('Specialization')},universityDefaults:defaults});
 assert.equal(payload.campus,'Ahmedabad');assert.equal(payload.course,'UG');assert.equal(payload.specialization,csv.Specialization);assert.equal(payload.Campus,undefined);
 }
});
test('fixed defaults also respect supplied CSV aliases',()=>{
 const {payload}=buildPayload(csv,{apiType:'nopaperforms',columnMapping:{__fixed_campus:defaults.campus}});assert.equal(payload.campus,'Ahmedabad');
});
