import test from 'node:test';
import assert from 'node:assert/strict';
import { applyInboundFieldOverrides, matchingFailureRetries, mergePartnerMapping, redactPartnerMapping } from './inbound-field-overrides.mjs';
import { buildPayload } from './lead-payload.mjs';

const mapping = {
  __field_course: JSON.stringify({ fieldName: 'program', sourceType: 'lead_data', sourceKey: 'course' }),
  __field_campus: JSON.stringify({ fieldName: 'campus', sourceType: 'static', staticValue: 'Noida' }),
  __field_secret: JSON.stringify({ fieldName: 'secret_key', sourceType: 'dynamic', dynamicType: 'secret_key' }),
};
const university = { column_mapping: mapping };
const rules = { defaults: [{ targetField: 'program', value: 'MBA' }, { targetField: 'campus', value: 'Greater Noida' }],
  transforms: [{ sourceField: 'city', equals: 'Delhi', targetField: 'program', value: 'BBA' }] };

test('route field values use a condition, then a fallback, without changing the university', () => {
  const first = { name: 'A', city: 'Delhi', course: '', email: 'a@example.com' };
  const changed = applyInboundFieldOverrides(first, first, university, rules);
  const config = { apiType: 'generic', columnMapping: changed.columnMapping, universityDefaults: {} };
  assert.equal(buildPayload(first, config).payload.program, 'BBA');
  assert.equal(buildPayload(first, config).payload.campus, 'Greater Noida');
  assert.equal(JSON.parse(mapping.__field_campus).staticValue, 'Noida');
  const second = { ...first, city: 'Mumbai', course: 'BTech' };
  const secondConfig = applyInboundFieldOverrides(second, second, university, rules);
  assert.equal(buildPayload(second, { ...config, columnMapping: secondConfig.columnMapping }).payload.program, 'BTech');
});

test('an always-send value replaces a nonempty lead field for this route only', () => {
  const configured = { column_mapping: { __field_source: JSON.stringify({ fieldName: 'source', sourceType: 'lead_data', sourceKey: 'source' }) } };
  const lead = { source: 'Facebook Lead Ads' };
  const changed = applyInboundFieldOverrides(lead, lead, configured, {
    fixed: [{ targetField: 'source', value: 'dekhocampus' }], defaults: [{ targetField: 'source', value: 'fallback' }],
  });
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: changed.columnMapping }).payload.source, 'dekhocampus');
  assert.equal(lead.source, 'Facebook Lead Ads');
});

test('route overrides cannot create new partner fields or replace credentials', () => {
  const lead = { name: 'A' };
  const changed = applyInboundFieldOverrides(lead, lead, university, { defaults: [
    { targetField: 'secret_key', value: 'wrong' }, { targetField: 'arbitrary', value: 'wrong' },
  ] });
  assert.equal(changed, null);
});

test('a route can correct one incoming field mapping without changing the integration', () => {
  const configured = { column_mapping: {
    __field_mobile: JSON.stringify({ fieldName: 'CandidateMobile', sourceType: 'lead_data', sourceKey: 'city' }),
  } };
  const lead = { city: 'Delhi', mobile: '9876543210' };
  const changed = applyInboundFieldOverrides(lead, lead, configured, {
    sources: [{ targetField: 'CandidateMobile', sourceField: 'mobile' }],
  });
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: changed.columnMapping }).payload.CandidateMobile, '9876543210');
  assert.equal(JSON.parse(configured.column_mapping.__field_mobile).sourceKey, 'city');
});

test('an empty equals value matches blank or missing incoming fields only', () => {
  const settings = { transforms: [{ sourceField: 'state', equals: '', targetField: 'program', value: 'Unknown state' }] };
  for (const lead of [{ state: '' }, { state: '  ' }, {}]) {
    const changed = applyInboundFieldOverrides(lead, lead, university, settings);
    assert.equal(JSON.parse(changed.columnMapping.__field_course).staticValue, 'Unknown state');
  }
  assert.equal(applyInboundFieldOverrides({ state: 'Delhi' }, { state: 'Delhi' }, university, settings), null);
});

test('retry correction replaces a rejected nonempty field only during retry', () => {
  const lead = { name: 'A', city: 'Gurugram', course: 'BTech', email: 'a@example.com' };
  const settings = { retry: [
    { targetField: 'program', value: 'B.Tech. (Computer Science and Engineering)' },
    { targetField: 'campus', value: 'Noida' },
  ] };
  assert.equal(applyInboundFieldOverrides(lead, lead, university, settings), null);
  const changed = applyInboundFieldOverrides(lead, lead, university, settings, { retry: true });
  const payload = buildPayload(lead, { apiType: 'generic', columnMapping: changed.columnMapping }).payload;
  assert.equal(payload.program, 'B.Tech. (Computer Science and Engineering)');
  assert.equal(payload.campus, 'Noida');
});

test('All Leads Medium column uses the normalized incoming lead medium', () => {
  const lead = { leadMedium: 'paid' };
  const changed = applyInboundFieldOverrides(lead, lead, university, {
    transforms: [{ sourceField: 'leadMedium', equals: 'paid', targetField: 'program', value: 'Paid campaign' }],
  });
  assert.equal(JSON.parse(changed.columnMapping.__field_course).staticValue, 'Paid campaign');
});

test('partner credentials stay hidden from team configuration while delivery retains them', () => {
  const stored = { __static_AccessKey: 'private', __field_key: JSON.stringify({ fieldName: 'AccessKey', sourceType: 'static', staticValue: 'private' }) };
  const visible = redactPartnerMapping(stored);
  assert.equal(visible.__static_AccessKey, '');
  assert.equal(JSON.parse(visible.__field_key).staticValue, '');
  const merged = mergePartnerMapping(stored, visible);
  assert.equal(merged.__static_AccessKey, 'private');
  assert.equal(JSON.parse(merged.__field_key).staticValue, 'private');
});

test('different partner failures select only their state or city correction', () => {
  const configured = { column_mapping: {
    __field_state: JSON.stringify({ fieldName: 'field_state', sourceType: 'lead_data', sourceKey: 'state' }),
    __field_city: JSON.stringify({ fieldName: 'field_city', sourceType: 'lead_data', sourceKey: 'city' }),
  } };
  const lead = { state: 'DL', city: 'N D' };
  const settings = { failureRetries: [
    { responseContains: 'Invalid state', sourceField: 'state', incomingEquals: 'DL', targetField: 'field_state', value: 'Delhi' },
    { responseContains: 'Invalid city', sourceField: 'city', incomingEquals: 'N D', targetField: 'field_city', value: 'New Delhi' },
  ] };
  assert.equal(matchingFailureRetries(settings, lead, 'Invalid state supplied').length, 1);
  const state = applyInboundFieldOverrides(lead, lead, configured, settings, { retry: true, retryResponse: 'Invalid state supplied' });
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: state.columnMapping }).payload.field_state, 'Delhi');
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: state.columnMapping }).payload.field_city, 'N D');
  const city = applyInboundFieldOverrides(lead, lead, configured, settings, { retry: true, retryResponse: 'Invalid city supplied' });
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: city.columnMapping }).payload.field_state, 'Delhi');
  assert.equal(buildPayload(lead, { apiType: 'generic', columnMapping: city.columnMapping }).payload.field_city, 'New Delhi');
  assert.equal(matchingFailureRetries(settings, lead, 'Request timed out').length, 0);
  assert.equal(matchingFailureRetries(settings, { ...lead, state: 'MH' }, 'Invalid state supplied').length, 0);
});

test('blank location corrections are reused on clear partner rejection unless explicitly overridden', () => {
  const lead = { state: 'DL', city: 'N D' };
  const settings = { transforms: [
    { sourceField: 'state', equals: '', targetField: 'state', value: 'Delhi' },
    { sourceField: 'city', equals: '', targetField: 'city', value: 'New Delhi' },
  ] };
  assert.deepEqual(matchingFailureRetries(settings, lead, 'Invalid state supplied').map((row) => row.value), ['Delhi']);
  assert.deepEqual(matchingFailureRetries(settings, lead, 'City is incorrect').map((row) => row.value), ['New Delhi']);
  assert.deepEqual(matchingFailureRetries(settings, lead, '{"status":"Fail","message":"State name did not matched."}').map((row) => row.value), ['Delhi']);
  for (const response of ['State is required', 'Please select a valid state', 'state code does not exist',
    '{"errors":{"state":"Unsupported value"}}']) {
    assert.deepEqual(matchingFailureRetries(settings, lead, response).map((row) => row.value), ['Delhi']);
  }
  assert.deepEqual(matchingFailureRetries(settings, lead, 'City ID not found').map((row) => row.value), ['New Delhi']);
  assert.equal(matchingFailureRetries(settings, lead, '{"status":"Success","state":"Delhi"}').length, 0);
  assert.equal(matchingFailureRetries(settings, lead, 'Request timed out').length, 0);
  assert.deepEqual(matchingFailureRetries({ ...settings, failureRetries: [
    { sourceField: 'state', targetField: 'state', responseContains: 'Invalid state', value: 'Delhi NCR' },
  ] }, lead, 'Invalid state supplied').map((row) => row.value), ['Delhi NCR']);
});

test('LPU retry sends its saved state or city default for the exact partner rejection', () => {
  const configured = { column_mapping: { state: 'state', city: 'city' } };
  const lead = { state: 'Maharastra', city: 'Mumbai' };
  const settings = { transforms: [
    { sourceField: 'state', equals: '', targetField: 'state', value: 'Punjab' },
    { sourceField: 'city', equals: '', targetField: 'city', value: 'Patiala' },
  ] };
  const state = applyInboundFieldOverrides(lead, lead, configured, settings,
    { retry: true, retryResponse: '{"status":"Fail","message":"State name did not matched."}' });
  const statePayload = buildPayload(lead, { apiType: 'generic', columnMapping: state.columnMapping }).payload;
  assert.equal(statePayload.state, 'Punjab');
  assert.equal(statePayload.city, 'Mumbai');
  const city = applyInboundFieldOverrides(lead, lead, configured, settings,
    { retry: true, retryResponse: '{"status":"Fail","message":"City name did not matched."}' });
  const cityPayload = buildPayload(lead, { apiType: 'generic', columnMapping: city.columnMapping }).payload;
  assert.equal(cityPayload.state, 'Maharashtra');
  assert.equal(cityPayload.city, 'Patiala');
});

for (const [university, fixed] of Object.entries({
  GEU: {source:'dekhocampus',medium:'DCM100',campaign:'DCM100',campus:'Computer Science Engineering',course:'UG',specialization:'B.Tech CSE',cf_course_type:'Regular'},
  Hill: {source:'dekhocampus',medium:'DCM100',campaign:'DCM100',cf_campus:'GEHUDDN',cf_course:'B.Tech CSE',cf_department:'Computer Science Engineering',cf_level:'UG'},
})) {
  for (const route of ['automation','upload','Pronto','retry']) test(`${university} fixed settings override stale ${route} payloads without changing the source lead`, () => {
    const stored = {__field_name:JSON.stringify({fieldName:'name',sourceType:'lead_data',sourceKey:'name'})};
    for(const [fieldName,staticValue] of Object.entries(fixed))stored['__field_'+fieldName]=JSON.stringify({fieldName,sourceType:'static',staticValue,enforceOnDelivery:true});
    const supplied = {...stored,__field_wrong:JSON.stringify({fieldName:'SOURCE',sourceType:'static',staticValue:'wrong'}),__static_medium:'old',__fixed_campaign:'old',oldSource:'source'};
    for(const [key,value] of Object.entries(supplied))if(key.startsWith('__field_')&&key!=='__field_name')supplied[key]=JSON.stringify({...JSON.parse(value),staticValue:'old'});
    const lead={name:'Aman Sharma',source:'Facebook Lead Ads',leadSource:'DMF100',medium:'paid',campaign:'Original campaign',...Object.fromEntries(Object.keys(fixed).filter(k=>!['source','medium','campaign'].includes(k)).map(k=>[k,'old']))};
    const original=structuredClone(lead);
    const merged=mergePartnerMapping(stored,supplied);
    const {payload}=buildPayload(lead,{apiType:'nopaperforms',columnMapping:merged,customColumnMapping:{source:'source'},collegeId:'sample',secretKey:'sample'});
    for(const [key,value] of Object.entries(fixed))assert.equal(payload[key],value);
    assert.equal(payload.SOURCE,undefined);
    assert.deepEqual(lead,original);
    assert.equal(payload.name,lead.name);
  });
}

test('ordinary mappings remain overridable and caller metadata cannot replace server-fixed values', () => {
 const stored={__field_source:JSON.stringify({fieldName:'source',sourceType:'static',staticValue:'saved'})};
 const supplied={__field_source:JSON.stringify({fieldName:'source',sourceType:'static',staticValue:'route',enforceOnDelivery:true})};
 assert.equal(JSON.parse(mergePartnerMapping(stored,supplied).__field_source).staticValue,'route');
});
