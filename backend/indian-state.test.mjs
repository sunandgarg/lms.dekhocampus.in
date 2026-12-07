import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIndianState } from './indian-state.mjs';
import { normalizeGenericLead } from './generic-inbound.mjs';
import { buildPayload } from './lead-payload.mjs';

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
