import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskContactData, maskContactText, maskEmail, maskMobile } from './mask-contact.mjs';

test('contact masking keeps only the requested email and mobile edges', () => {
  assert.equal(maskEmail('sunandgarg@gmail.com'), 's******g@gmail.com');
  assert.equal(maskMobile('8700602524'), '8***4');
  assert.equal(maskMobile('+91 8700602524'), '8***4');
  assert.equal(maskContactText('Call +91 8700602524 or sunandgarg@gmail.com'), 'Call 8***4 or s******g@gmail.com');
});

test('nested lead data and partner responses mask contact names and details', () => {
  const data = { name: 'Sunand Garg', email: 'sunandgarg@gmail.com', mobile: '8700602524',
    extra_data: { original_mobile: '+91 8700602524', response: '{"phone":"8700602524"}' } };
  assert.deepEqual(maskContactData(data), { name: 'S***** G***', email: 's******g@gmail.com', mobile: '8***4',
    extra_data: { original_mobile: '8***4', response: '{"phone":"8***4"}' } });
});

test('opaque lead IDs remain usable while contact fields stay masked', () => {
  const id = 'af25ab94-1234-4d0e-8a0e-fd7b4cde6688';
  assert.deepEqual(maskContactData({ id, batch_ids: [id], mobile: '8700602524' }),
    { id, batch_ids: [id], mobile: '8***4' });
});
