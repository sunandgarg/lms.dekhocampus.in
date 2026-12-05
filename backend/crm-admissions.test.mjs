import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationDocument, applicationFormData, crmAdmissions, recordInvoicePayment, rupeesInPaise } from './crm-admissions.mjs';

test('staff intake retains supported answers and keeps credentials out of applications', () => {
  const form = { form_config: { fields: [
    { name: 'name', label: 'Name', required: true },
    { name: 'email', label: 'Email address', type: 'email', required: true },
    { name: 'course', label: 'Course', type: 'select', options: ['MBA', 'BCA'] },
    { name: 'token', label: 'Token', type: 'hidden', required: true },
  ] } };
  assert.deepEqual({ ...applicationFormData(form, {
    name: ' Applicant ', email: 'applicant@example.test', course: 'MBA', token: 'private', extra: 'injected',
  }) }, { name: 'Applicant', email: 'applicant@example.test', course: 'MBA' });
  assert.throws(() => applicationFormData(form, { name: 'Applicant', email: 'abc' }), /valid Email/);
  assert.throws(() => applicationFormData(form, { name: 'Applicant', email: 'a@b.test', course: 'Other' }), /valid Course/);
});

test('fee amounts use paise and receipt retries cannot overpay or duplicate an invoice', () => {
  const invoice = { amount: rupeesInPaise('1999.01'), payments: [] };
  const payment = { id: 'receipt1', amount: rupeesInPaise('999.99'), method: 'UPI', reference: 'T123', date: '2026-12-06' };
  assert.equal(invoice.amount, 199901);
  const updated = recordInvoicePayment(invoice, payment);
  assert.equal(updated.payments.length, 1);
  assert.equal(recordInvoicePayment(updated, payment), updated);
  assert.throws(() => recordInvoicePayment(updated, { ...payment, amount: 1 }), /different receipt/);
  assert.throws(() => recordInvoicePayment(updated, { ...payment, id: 'receipt2' }), /already exists/);
  assert.throws(() => recordInvoicePayment(updated, { ...payment, id: 'receipt2', reference: 'T456', amount: 100000 }), /outstanding balance/);
  assert.throws(() => rupeesInPaise('0.001'), /decimal places/);
  assert.throws(() => rupeesInPaise('0'), /greater than zero/);
});

test('attachments enforce size and file signature against the extension', () => {
  const pdf = Buffer.from('%PDF-1.7\n');
  assert.deepEqual(applicationDocument(pdf.toString('base64'), 'result.pdf'), pdf);
  assert.throws(() => applicationDocument(pdf.toString('base64'), 'result.png'), /match/);
  assert.throws(() => applicationDocument(Buffer.alloc(1048577).toString('base64'), 'result.pdf'), /up to 1 MB/);
});

test('application documents round trip in private storage and retry without a second write', async () => {
  const applicationId = '12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const documentId = '12345678-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  let application = { id: applicationId };
  const artifacts = new Map();
  let puts = 0;
  const db = {
    async getConnection() { return this; },
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.startsWith('UPDATE')) {
        application = JSON.parse(params[0]);
        return [{ affectedRows: 1 }];
      }
      return [params[1] === applicationId ? [{ data: application }] : []];
    },
  };
  const s3 = {
    async send({ input }) {
      assert.equal(input.Bucket, 'test-private');
      assert.equal(input.Key, `crm-documents/${applicationId}/${documentId}`);
      if (input.Body) {
        puts++;
        assert.equal(input.ContentDisposition, 'attachment');
        assert.equal(input.ServerSideEncryption, 'AES256');
        artifacts.set(input.Key, input.Body);
        return {};
      }
      const body = artifacts.get(input.Key);
      return { ContentLength: body.length, Body: { transformToByteArray: async () => body } };
    },
  };
  const request = {
    action: 'attach', id: applicationId, document_id: documentId,
    name: 'marks.pdf', base64: Buffer.from('%PDF-1.7\n').toString('base64'),
  };
  const config = { s3, bucket: 'test-private' };
  const user = { id: 'staff' };
  const attached = await crmAdmissions(db, user, request, config);
  assert.deepEqual(attached.attachments.map(({ id, name }) => ({ id, name })), [{ id: documentId, name: request.name }]);
  await crmAdmissions(db, user, request, config);
  assert.equal(puts, 1);
  assert.deepEqual(await crmAdmissions(db, user, { ...request, action: 'download' }, config),
    { name: request.name, base64: request.base64 });
  await assert.rejects(crmAdmissions(db, user, { ...request, action: 'download', id: documentId }, config), /Attachment could not be found/);
});
