import { executeRecords } from './records.mjs';
import { intakeIdentity } from './crm-intake.mjs';
import { applicationFormData } from './crm-admissions.mjs';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TYPES = new Set(['text', 'email', 'phone', 'textarea', 'select', 'checkbox', 'date', 'number']);
const counters = new Map();
let windowStart = 0;
let total = 0;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function requestLimit(ip) {
  const now = Date.now();
  if (now - windowStart >= 60_000) {
    counters.clear();
    windowStart = now;
    total = 0;
  }
  const attempts = counters.get(ip) || 0;
  if (attempts >= 10 || total >= 180) fail('Too many form attempts. Try again in one minute.', 429);
  counters.set(ip, attempts + 1);
  total++;
}

export function publicFormDefinition(form) {
  if (!form?.is_active || form.form_config?.public_enabled !== true) fail('This enquiry form is unavailable', 404);
  const fields = form.form_config.fields;
  const names = new Set();
  if (!Array.isArray(fields) || !fields.length || fields.length > 20) fail('This enquiry form is unavailable', 404);
  const safeFields = fields.map(field => {
    if (!field || typeof field.name !== 'string' || !/^[a-z][\w-]{0,99}$/i.test(field.name) ||
      ['constructor', 'prototype'].includes(field.name) || names.has(field.name) || !TYPES.has(field.type)) {
      fail('This enquiry form is unavailable', 404);
    }
    names.add(field.name);
    const options = field.type === 'select' && Array.isArray(field.options)
      ? [...new Set(field.options.filter(item => typeof item === 'string' && item.trim() && item.length <= 100).map(item => item.trim()))].slice(0, 20) : [];
    if (field.type === 'select' && options.length === 0) fail('This enquiry form is unavailable', 404);
    return { name: field.name, type: field.type, label: String(field.label || field.name).slice(0, 150),
      required: field.required === true, options };
  });
  if (!safeFields.some(field => field.name === 'name' && field.type === 'text' && field.required) ||
      !safeFields.some(field => field.name === 'email' && field.required && field.type === 'email' ||
        field.name === 'mobile' && field.required && field.type === 'phone')) fail('This enquiry form is unavailable', 404);
  return { name: String(form.name).slice(0, 150), description: String(form.description || '').slice(0, 1000), fields: safeFields };
}

export async function getCrmCaptureForm(db, id) {
  if (!UUID.test(id)) fail('This enquiry form is unavailable', 404);
  const [[row]] = await db.execute("SELECT data FROM lms_records WHERE collection = 'lead_capture_forms' AND id = ?", [id]);
  return publicFormDefinition(row?.data);
}

export async function submitCrmCaptureForm(db, formId, input, ip) {
  if (!UUID.test(formId)) fail('This enquiry form is unavailable', 404);
  requestLimit(ip || 'unknown');
  if (input?.consent !== true || !UUID.test(String(input?.id || ''))) fail('Confirm consent and submit the form again');
  if (input.website) return { accepted: true };
  const connection = await db.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    const [[row]] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'lead_capture_forms' AND id = ? FOR UPDATE", [formId]);
    const form = row?.data;
    const publicForm = publicFormDefinition(form);
    const values = applicationFormData({ form_config: { fields: publicForm.fields } }, input.values);
    const identity = intakeIdentity(values);
    if (!identity || !values.name || values.name.length > 255) fail('Enter a name and a valid email or mobile');
    const [[existing]] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'form_submissions' AND id = ?", [input.id]);
    if (existing) {
      if (existing.data.form_id !== formId || Object.keys(values).some(key => existing.data.submission_data?.[key] !== values[key]) ||
          Object.keys(existing.data.submission_data || {}).length !== Object.keys(values).length) fail('This submission has already been used', 409);
      await connection.commit();
      return { accepted: true };
    }
    const [contacts] = await connection.execute(`SELECT id FROM lms_records WHERE collection = 'crm_contacts'
      AND ${identity.email ? 'record_email = ?' : "COALESCE(record_email, '') IN ('', 'null')"}
      AND ${identity.mobile ? "RIGHT(REGEXP_REPLACE(record_mobile, '[^0-9]', ''), 10) = ?" : "COALESCE(record_mobile, '') IN ('', 'null')"}
      ORDER BY created_at, id LIMIT 1`, [identity.email, identity.mobile].filter(Boolean));
    const contactId = contacts[0]?.id || identity.id;
    if (!contacts.length) {
      const { data: stage } = await executeRecords(connection, { table: 'pipeline_stages', select: 'id', single: true,
        filters: [{ field: form.default_stage_id ? 'id' : 'is_default', op: 'eq', value: form.default_stage_id || true }] });
      const now = new Date().toISOString();
      const contact = { id: contactId, name: values.name, email: identity.email || null, mobile: identity.mobile || null,
        source: 'Website form', course: values.course || null, city: values.city || null, state: values.state || null,
        university_id: form.university_id || null, stage_id: stage?.id || null, priority: 'medium', created_at: now, updated_at: now };
      await connection.execute("INSERT INTO lms_records (collection, id, data) VALUES ('crm_contacts', ?, ?) ON DUPLICATE KEY UPDATE id = id",
        [contactId, JSON.stringify(contact)]);
    }
    await executeRecords(connection, { table: 'form_submissions', action: 'insert', values: {
      id: input.id, form_id: formId, contact_id: contactId, submission_data: values, utm_source: 'CRM website form',
    } });
    await executeRecords(connection, { table: 'crm_activities', action: 'insert', values: {
      contact_id: contactId, type: 'system', title: 'Website enquiry submitted',
      description: publicForm.name, metadata: { form_id: formId, submission_id: input.id, contact_consent: true },
    } });
    await executeRecords(connection, { table: 'lead_capture_forms', action: 'update', filters: [{ field: 'id', op: 'eq', value: formId }],
      values: { submissions_count: Number(form.submissions_count || 0) + 1 } });
    await connection.commit();
    return { accepted: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
