import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIndianState } from './indian-state.mjs';
import { normalizeGenericLead } from './generic-inbound.mjs';
import { buildPayload } from './lead-payload.mjs';

test('all 28 states and 8 union territories accept their names and official short codes', () => {
  const regions = [
    ['AN', 'Andaman and Nicobar Islands'], ['AP', 'Andhra Pradesh'], ['AR', 'Arunachal Pradesh'],
    ['AS', 'Assam'], ['BR', 'Bihar'], ['CH', 'Chandigarh'], ['CG', 'Chhattisgarh'],
    ['ND', 'Dadra and Nagar Haveli and Daman and Diu'], ['DL', 'Delhi'], ['GA', 'Goa'],
    ['GJ', 'Gujarat'], ['HR', 'Haryana'], ['HP', 'Himachal Pradesh'], ['JK', 'Jammu and Kashmir'],
    ['JH', 'Jharkhand'], ['KA', 'Karnataka'], ['KL', 'Kerala'], ['LA', 'Ladakh'],
    ['LD', 'Lakshadweep'], ['MP', 'Madhya Pradesh'], ['MH', 'Maharashtra'], ['MN', 'Manipur'],
    ['ML', 'Meghalaya'], ['MZ', 'Mizoram'], ['NL', 'Nagaland'], ['OD', 'Odisha'],
    ['PY', 'Puducherry'], ['PB', 'Punjab'], ['RJ', 'Rajasthan'], ['SK', 'Sikkim'],
    ['TN', 'Tamil Nadu'], ['TS', 'Telangana'], ['TR', 'Tripura'], ['UP', 'Uttar Pradesh'],
    ['UK', 'Uttarakhand'], ['WB', 'West Bengal'],
  ];
  assert.equal(regions.length, 36);
  for (const [code, name] of regions) {
    assert.equal(normalizeIndianState(code), name, code);
    assert.equal(normalizeIndianState(name), name);
    assert.equal(normalizeIndianState(name.toLowerCase().replaceAll(' ', '')), name);
  }
});

test('observed state spelling variants are corrected without guessing from cities', () => {
  for (const [input, expected] of [
    ['महाराष्ट्र', 'Maharashtra'], ['राजस्थान', 'Rajasthan'], ['उत्तर प्रदेश', 'Uttar Pradesh'],
    ['बिहार', 'Bihar'], ['Karnat', 'Karnataka'], ['Andhar prasha', 'Andhra Pradesh'],
    ['Noida UP', 'Uttar Pradesh'], ['Tamilnadu. INDIA.', 'Tamil Nadu'],
    ['u.t. of Dadra & Nagar Haveli', 'Dadra and Nagar Haveli and Daman and Diu'],
    ['Jammu & Kashmir', 'Jammu and Kashmir'], ['Telangana State', 'Telangana'],
    ['Mahesana, Gujarat.', 'Gujarat'], ['Indore madhya pradesh', 'Madhya Pradesh'],
    ['Chimur, Chandrapur, Maharashtra', 'Maharashtra'], ['karantka', 'Karnataka'],
    ['हरियाणा', 'Haryana'], ['తెలంగాణ', 'Telangana'],
  ]) assert.equal(normalizeIndianState(input), expected);
  for (const value of ['Hyderabad', 'Mumbai', 'India', 'Vxkbct', '']) {
    assert.equal(normalizeIndianState(value), value);
  }
});

test('recognizes Andhra Pradesh variants and leaves uncertain states unchanged', () => {
  for (const value of ['AP', 'andrapradesh', 'andhrapradesh', 'andhra', 'apradesh', 'Andhra Pradesh']) {
    assert.equal(normalizeIndianState(value), 'Andhra Pradesh');
  }
  assert.equal(normalizeIndianState('dl'), 'Delhi');
  for (const value of ['Delhi', 'dli', 'delhii', 'new delhi', 'delhincr']) {
    assert.equal(normalizeIndianState(value), 'Delhi');
  }
  for (const [input, expected] of [
    ['gujrat', 'Gujarat'], ['maharastra', 'Maharashtra'], ['orissa', 'Odisha'],
    ['telengana', 'Telangana'], ['uttaranchal', 'Uttarakhand'], ['tamil nadu', 'Tamil Nadu'],
    ['wb', 'West Bengal'], ['karanataka', 'Karnataka'], ['punjab', 'Punjab'],
  ]) assert.equal(normalizeIndianState(input), expected);
  assert.equal(normalizeIndianState('Unknown region'), 'Unknown region');
  assert.equal(normalizeIndianState(''), '');
});

test('intake keeps the submitted state while routing with the canonical name', () => {
  const { lead, leadData, extra } = normalizeGenericLead({ email: 'student@example.com', state: 'andrapradesh' },
    { source_label: 'Website', field_map: {} });
  assert.equal(lead.state, 'Andhra Pradesh');
  assert.equal(leadData.state, 'Andhra Pradesh');
  assert.equal(extra.original_state, 'andrapradesh');
  assert.equal(extra.state, 'Andhra Pradesh');
});

test('CSV partner payload normalizes state without changing the uploaded row', () => {
  const row = { email: 'student@example.com', mobile: '9876543210', state: 'ap' };
  const { payload } = buildPayload(row, { apiType: 'generic', columnMapping: {} });
  assert.equal(payload.state, 'Andhra Pradesh');
  assert.equal(row.state, 'ap');
});
