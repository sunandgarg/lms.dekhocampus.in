import { createHash } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { executeRecords } from './records.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APPLICATION_STAGES = new Set(['submitted', 'in_review', 'needs_documents', 'offered', 'enrolled', 'closed']);
const PAYMENT_METHODS = new Set(['UPI', 'Bank transfer', 'Cash', 'Card', 'Cheque', 'Other']);
const PRIVATE_FIELD = /password|secret|token|api[_-]?key|authorization/i;
const MAX_DOCUMENT_BYTES = 1024 * 1024;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function string(value, label, max, required = true) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max) fail(`${label} must ${required ? 'have 1 to' : 'be at most'} ${max} characters`);
  return result;
}

function uuid(value, label) {
  if (typeof value !== 'string' || !UUID.test(value)) fail(`Invalid ${label}`);
  return value;
}

export function rupeesInPaise(value) {
  if (typeof value !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) fail('Enter an amount in rupees with at most two decimal places');
  const [rupees, paise = ''] = value.split('.');
  const minorUnits = Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
  if (minorUnits <= 0) fail('Amount must be greater than zero');
  return minorUnits;
}

function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`Enter a valid ${label}`);
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) fail(`Enter a valid ${label}`);
  return value;
}

function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format();
}

async function transaction(db, work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function lockRecord(db, collection, id) {
  const [[row]] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND id = ? FOR UPDATE', [collection, id]);
  return row?.data;
}

async function updateRecord(db, collection, id, data) {
  await db.execute('UPDATE lms_records SET data = ? WHERE collection = ? AND id = ?', [JSON.stringify(data), collection, id]);
}

export function applicationFormData(form, values) {
  const fields = form.form_config?.fields;
  if (!Array.isArray(fields) || !fields.length || fields.length > 60) fail('The form needs between 1 and 60 fields');
  if (!values || typeof values !== 'object' || Array.isArray(values)) fail('Enter the application details');
  const output = Object.create(null);
  for (const field of fields) {
    if (typeof field?.name !== 'string' || !/^[\w-]{1,100}$/.test(field.name) || ['__proto__', 'constructor', 'prototype'].includes(field.name)) {
      fail('Fix the field configuration before recording applications');
    }
    if (['hidden', 'password'].includes(field.type) || PRIVATE_FIELD.test(field.name)) continue;
    const label = field.label || field.name;
    const value = string(values[field.name], label, field.type === 'textarea' ? 3000 : 500, Boolean(field.required));
    if (!value) continue;
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail(`Enter a valid ${label}`);
    if (field.type === 'phone' && (!/^\+?[\d .()\-]+$/.test(value) || !/^\d{7,15}$/.test(value.replace(/\D/g, '')))) fail(`Enter a valid ${label}`);
    if (field.type === 'number' && !Number.isFinite(Number(value))) fail(`Enter a valid ${label}`);
    if (field.type === 'date') date(value, label);
    if (field.type === 'select' && Array.isArray(field.options) && !field.options.includes(value)) fail(`Choose a valid ${label}`);
    if (field.type === 'checkbox' && value !== 'yes') fail(`Confirm ${label}`);
    output[field.name] = value;
  }
  return output;
}

function publicAttachments(record) {
  return (record.crm_attachments || []).map(({ id, name, added_at }) => ({ id, name, added_at }));
}

export function applicationDocument(base64, name) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) fail('Choose a PDF, PNG or JPEG up to 1 MB');
  const body = Buffer.from(base64, 'base64');
  if (body.length > MAX_DOCUMENT_BYTES) fail('Choose a file up to 1 MB');
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
  const pdf = extension === 'pdf' && body.subarray(0, 5).toString('ascii') === '%PDF-';
  const png = extension === 'png' && body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg = (extension === 'jpg' || extension === 'jpeg') && body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  if (!pdf && !png && !jpeg) fail('File content must match its PDF, PNG or JPEG extension');
  return body;
}

export async function crmAdmissions(db, user, input, { s3, bucket } = {}) {
  if (input?.action === 'list') {
    const page = input.page ?? 0;
    if (!Number.isInteger(page) || page < 0 || page > 20000) fail('Invalid page');
    const status = input.status || '';
    if (status && !APPLICATION_STAGES.has(status)) fail('Choose an application status');
    const formId = input.form_id ? uuid(input.form_id, 'application form') : '';
    const search = string(input.search, 'Search', 150, false);
    const params = ['form_submissions'];
    const filters = ['collection = ?'];
    if (formId) {
      filters.push("data->>'$.form_id' = ?");
      params.push(formId);
    }
    if (status) {
      filters.push("COALESCE(data->>'$.admissions_review.status', 'submitted') = ?");
      params.push(status);
    }
    if (search) {
      filters.push(`LOWER(CONCAT_WS(' ', data->>'$.submission_data.name', data->>'$.submission_data.full_name',
        data->>'$.submission_data.email', data->>'$.submission_data.mobile', data->>'$.submission_data.phone')) LIKE ? ESCAPE '!'`);
      params.push(`%${search.toLowerCase().replace(/[!%_]/g, '!$&')}%`);
    }
    const where = filters.join(' AND ');
    const [[total]] = await db.execute(`SELECT COUNT(*) AS total FROM lms_records WHERE ${where}`, params);
    const [rows] = await db.execute(`SELECT data FROM lms_records WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?`, [...params, page * 50]);
    return { count: Number(total.total), items: rows.map(({ data }) => ({
      id: data.id, form_id: data.form_id, created_at: data.created_at, utm_source: data.utm_source,
      submission_data: data.submission_data, admissions_review: data.admissions_review, attachments: publicAttachments(data),
    })) };
  }
  if (input?.action === 'record') {
    const formId = uuid(input.form_id, 'application form');
    const id = uuid(input.id, 'application');
    return transaction(db, async (tx) => {
      const form = await lockRecord(tx, 'lead_capture_forms', formId);
      if (!form?.is_active) fail('Choose an active application form', 409);
      const submissionData = applicationFormData(form, input.values);
      const prior = await lockRecord(tx, 'form_submissions', id);
      if (prior) {
        if (prior.form_id !== formId ||
          Object.keys(prior.submission_data || {}).length !== Object.keys(submissionData).length ||
          Object.entries(submissionData).some(([key, value]) => prior.submission_data?.[key] !== value)) fail('This application was already saved with different details', 409);
        return prior;
      }
      const { data: record } = await executeRecords(tx, { table: 'form_submissions',
        action: 'insert', single: true, returnRows: true, values: {
          id, form_id: formId, submission_data: submissionData, utm_source: 'CRM staff entry',
        } });
      await updateRecord(tx, 'lead_capture_forms', formId, {
        ...form, submissions_count: Number(form.submissions_count || 0) + 1,
      });
      return record;
    });
  }

  if (input?.action === 'review') {
    const id = uuid(input.id, 'application');
    const status = input.status;
    if (!APPLICATION_STAGES.has(status)) fail('Choose an application status');
    const note = string(input.note, 'Review note', 3000, false);
    const checklist = input.documents;
    if (!Array.isArray(checklist) || checklist.length > 20) fail('Add up to 20 document checks');
    const documents = checklist.map((item) => {
      if (!['missing', 'received', 'verified'].includes(item?.status)) fail('Choose a document status');
      return { name: string(item.name, 'Document name', 120), status: item.status };
    });
    return transaction(db, async (tx) => {
      const record = await lockRecord(tx, 'form_submissions', id);
      if (!record) fail('Application could not be found', 404);
      const previous = record.admissions_review?.reviewed_at || null;
      if ((input.previous_reviewed_at || null) !== previous) fail('This application was reviewed in another session. Refresh it before saving.', 409);
      record.admissions_review = { status, note, documents, reviewed_at: new Date().toISOString(), reviewed_by: user.id };
      await updateRecord(tx, 'form_submissions', id, record);
      return record;
    });
  }

  if (input?.action === 'attach' || input?.action === 'download') {
    if (!s3 || !bucket) fail('Private document storage is unavailable', 503);
    const id = uuid(input.id, 'application');
    const documentId = uuid(input.document_id, 'attachment');
    const key = `crm-documents/${id}/${documentId}`;
    if (input.action === 'download') {
      const [[row]] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND id = ?', ['form_submissions', id]);
      const attachment = row?.data?.crm_attachments?.find((item) => item.id === documentId);
      if (!attachment) fail('Attachment could not be found', 404);
      let result;
      try {
        result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(15_000) });
      } catch {
        fail('Could not download the private attachment', 503);
      }
      if (!result.Body || !result.ContentLength || result.ContentLength > MAX_DOCUMENT_BYTES) {
        result.Body?.destroy?.();
        fail('Attachment size could not be verified', 503);
      }
      return { name: attachment.name, base64: Buffer.from(await result.Body.transformToByteArray()).toString('base64') };
    }

    const name = string(input.name, 'File name', 160).replace(/[\u0000-\u001f\/\\]/g, '_');
    const body = applicationDocument(input.base64, name);
    const sha256 = createHash('sha256').update(body).digest('hex');
    return transaction(db, async (tx) => {
      const record = await lockRecord(tx, 'form_submissions', id);
      if (!record) fail('Application could not be found', 404);
      const attachments = record.crm_attachments || [];
      const original = attachments.find((attachment) => attachment.id === documentId);
      if (original) {
        if (original.sha256 !== sha256 || original.name !== name) fail('This attachment ID was used for a different document', 409);
        return { attachments: publicAttachments(record) };
      }
      if (attachments.length >= 20) fail('The application already has 20 attachments', 409);
      try {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body,
          ContentType: 'application/octet-stream', ContentDisposition: 'attachment', ServerSideEncryption: 'AES256' }),
        { abortSignal: AbortSignal.timeout(15_000) });
      } catch {
        fail('Could not save the private attachment', 503);
      }
      record.crm_attachments = [...attachments, { id: documentId, name, sha256, added_at: new Date().toISOString(), added_by: user.id }];
      await updateRecord(tx, 'form_submissions', id, record);
      return { attachments: publicAttachments(record) };
    });
  }

  fail('Unknown application action');
}

const COLLECTION = 'crm_fee_invoices';

export function recordInvoicePayment(invoice, payment) {
  const existing = invoice.payments.find((item) => item.id === payment.id);
  if (existing) {
    if (['amount', 'method', 'reference', 'date'].some((field) => existing[field] !== payment[field])) fail('Payment reference was already used for a different receipt', 409);
    return invoice;
  }
  if (payment.reference && invoice.payments.some((item) => item.method === payment.method && item.reference === payment.reference)) fail('This payment reference already exists on the invoice', 409);
  const outstanding = invoice.amount - invoice.payments.reduce((sum, receipt) => sum + receipt.amount, 0);
  if (payment.amount <= 0 || payment.amount > outstanding) fail('Payment exceeds the outstanding balance', 409);
  return { ...invoice, payments: [...invoice.payments, payment] };
}

export async function crmFees(db, user, input) {
  if (input?.action === 'list') {
    const limit = 200;
    const offset = input.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000000) fail('Invalid page');
    const [rows] = await db.execute('SELECT data FROM lms_records WHERE collection = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?', [COLLECTION, limit + 1, offset]);
    return { invoices: rows.slice(0, limit).map((row) => row.data), has_more: rows.length > limit };
  }
  if (input?.action === 'create') {
    const id = uuid(input.id, 'invoice');
    const candidate = {
      id, student: string(input.student, 'Student name', 255), purpose: string(input.purpose, 'Fee description', 255),
      application_id: input.application_id ? uuid(input.application_id, 'application') : null,
      amount: rupeesInPaise(input.amount), due_date: date(input.due_date, 'due date'),
      payments: [], created_at: new Date().toISOString(), created_by: user.id,
    };
    return transaction(db, async (tx) => {
      if (candidate.application_id && !await lockRecord(tx, 'form_submissions', candidate.application_id)) fail('Application could not be found', 404);
      await tx.execute('INSERT INTO lms_records (collection, id, data) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = id', [COLLECTION, id, JSON.stringify(candidate)]);
      const existing = await lockRecord(tx, COLLECTION, id);
      if (['student', 'purpose', 'application_id', 'amount', 'due_date'].some((field) => existing[field] !== candidate[field])) fail('This invoice was already saved with different details', 409);
      return existing;
    });
  }
  if (input?.action === 'record-payment') {
    const id = uuid(input.id, 'invoice');
    const method = input.method;
    if (!PAYMENT_METHODS.has(method)) fail('Choose a payment method');
    const received = date(input.date, 'payment date');
    if (received > today()) fail('Payment date cannot be in the future');
    const payment = { id: uuid(input.payment_id, 'payment'),
      amount: rupeesInPaise(input.amount), method, reference: string(input.reference, 'Receipt reference', 160, method !== 'Cash'),
      date: received, recorded_at: new Date().toISOString(), recorded_by: user.id };
    return transaction(db, async (tx) => {
      const invoice = await lockRecord(tx, COLLECTION, id);
      if (!invoice) fail('Invoice could not be found', 404);
      const updated = recordInvoicePayment(invoice, payment);
      await updateRecord(tx, COLLECTION, id, updated);
      return updated;
    });
  }
  fail('Unknown billing action');
}

const DIMENSIONS = {
  source: "c.data->>'$.source'",
  course: "c.data->>'$.course'",
  city: "c.data->>'$.city'",
  state: "c.data->>'$.state'",
  stage: "s.data->>'$.name'",
};
const CONTACTS = `FROM lms_records c
  LEFT JOIN lms_records s ON s.collection = 'pipeline_stages' AND s.id = c.data->>'$.stage_id'
  WHERE c.collection = 'crm_contacts' AND c.created_at >= ?`;
const ENROLLED = "LOWER(TRIM(s.data->>'$.name')) = 'enrolled'";

export async function crmAnalytics(db, input) {
  const days = input?.days ?? 30;
  const dimension = input?.dimension ?? 'source';
  if (![7, 30, 90].includes(days) || !Object.hasOwn(DIMENSIONS, dimension)) fail('Choose a valid report period and grouping');
  const start = new Date(`${today()}T00:00:00+05:30`);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const since = start.toISOString().slice(0, 19).replace('T', ' ');
  const [[summary]] = await db.execute(`SELECT COUNT(*) AS leads, COALESCE(SUM(${ENROLLED}), 0) AS enrolled,
    COALESCE(SUM(c.data->>'$.lead_quality' = 'hot'), 0) AS hot ${CONTACTS}`, [since]);
  const [groups] = await db.execute(`SELECT COALESCE(NULLIF(TRIM(${DIMENSIONS[dimension]}), ''), 'Unspecified') AS label,
    COUNT(*) AS leads, COALESCE(SUM(${ENROLLED}), 0) AS enrolled
    ${CONTACTS} GROUP BY label ORDER BY leads DESC, label LIMIT 500`, [since]);
  const [trend] = await db.execute(`SELECT DATE_FORMAT(DATE_ADD(c.created_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS date,
    COUNT(*) AS leads ${CONTACTS} GROUP BY date ORDER BY date`, [since]);
  const [[activity]] = await db.execute("SELECT COUNT(*) AS activities FROM lms_records WHERE collection = 'crm_activities' AND created_at >= ?", [since]);
  const [applications] = await db.execute(`SELECT COALESCE(data->>'$.admissions_review.status', 'submitted') AS status, COUNT(*) AS total
    FROM lms_records WHERE collection = 'form_submissions' AND created_at >= ? GROUP BY status`, [since]);
  const rows = groups.map((row) => ({ label: row.label, leads: Number(row.leads), enrolled: Number(row.enrolled) }));
  const remainder = Number(summary.leads) - rows.reduce((sum, row) => sum + row.leads, 0);
  if (remainder > 0) rows.push({ label: 'Other values', leads: remainder,
    enrolled: Number(summary.enrolled) - rows.reduce((sum, row) => sum + row.enrolled, 0) });
  const byDay = new Map(trend.map((row) => [row.date, Number(row.leads)]));
  return {
    leads: Number(summary.leads), enrolled: Number(summary.enrolled), hot: Number(summary.hot),
    activities: Number(activity.activities), groups: rows,
    trend: Array.from({ length: days }, (_, index) => {
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(start.getTime() + index * 86_400_000);
      return { date, leads: byDay.get(date) || 0 };
    }),
    applications: applications.map((row) => ({ status: row.status, total: Number(row.total) })),
  };
}
