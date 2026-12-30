import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUploadMobileField, mirrorUploadContact } from './uploadContactAliases.mjs';
import { buildPayload } from '../../../backend/lead-payload.mjs';
import { isTestLead } from '../../../backend/test-leads.mjs';

test('Amrita sample retains nationalNumber and location IDs, validates canonical mobile, remains a test lead', () => {
  const row = { fullName: 'test dc', email: 'testdc@dc.com', nationalNumber: '8787871898', stateId: '1', cityId: '10', otherCity: 'Coimbatore' };
  const lead = {};
  for (const [field, value] of Object.entries(row)) {
    lead[field] = value;
    mirrorUploadContact(lead, field, value);
  }
  assert.equal(lead.mobile, row.nationalNumber);
  assert.equal(lead.name, row.fullName);
  assert.equal(isTestLead(lead), true);
  const columnMapping = Object.fromEntries(Object.keys(row).map(field => [`__field_${field}`, JSON.stringify({fieldName: field, sourceKey: field, sourceType: 'lead_data'})]));
  const result = buildPayload(lead, { apiType: 'generic', columnMapping });
  assert.deepEqual(result.payload, row);
});

test('mobile aliases include Amrita and preserve explicit mobile values', () => {
  for (const field of ['nationalNumber', 'National Number', 'national_number', 'phone.number', 'mobile_number']) assert.equal(isUploadMobileField(field), true);
  assert.equal(isUploadMobileField('stateId'), false);
  assert.equal(isUploadMobileField('cityId'), false);
  const lead = { mobile: '9988776655' };
  mirrorUploadContact(lead, 'nationalNumber', '8787871898');
  assert.equal(lead.mobile, '9988776655');
});
