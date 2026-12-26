import { executeRecords } from './records.mjs';
import { redactPartnerMapping, sensitivePartnerField } from './inbound-field-overrides.mjs';
import { maskContactData } from './mask-contact.mjs';
import { createHash } from 'node:crypto';

const CONFIG_READ = new Set([
  'universities', 'programs', 'state_cities', 'course_specializations',
  'custom_columns', 'custom_column_values', 'multi_push_presets',
]);
const OWN_READ = new Map([
  ['upload_batches', 'user_id'], ['leads', 'user_id'], ['api_logs', 'user_id'],
  ['user_permissions', 'user_id'], ['profiles', 'id'],
]);
const BATCH_WRITES = new Set([
  'status', 'is_paused', 'is_cancelled', 'current_lead_index',
  'processed_count', 'completed_at', 'error_message',
]);

function forbidden() {
  const error = new Error('Access denied');
  error.status = 403;
  throw error;
}

export function isAdmin(user) {
  return user.role === 'admin' || user.role === 'super_admin';
}

export async function canUpload(db, user) {
  if (isAdmin(user)) return true;
  const { data } = await executeRecords(db, { table: 'user_permissions', select: 'permission',
    filters: [{ field: 'user_id', op: 'eq', value: user.id }], limit: 100 });
  return data.some((row) => ['*', 'lead-push', 'lead-push.upload'].includes(row.permission));
}

export async function prontoOnly(db, user) {
  if (isAdmin(user)) return false;
  const { data } = await executeRecords(db, { table: 'user_permissions', select: 'permission', filters: [{ field: 'user_id', op: 'eq', value: user.id }], limit: 100 });
  return data.some(row => row.permission === 'crm.pronto') && !data.some(row => row.permission === 'crm.counsellor');
}

export async function canCounsel(db, user) {
  if (isAdmin(user)) return true;
  const { data } = await executeRecords(db, { table: 'user_permissions', select: 'permission',
    filters: [{ field: 'user_id', op: 'eq', value: user.id }], limit: 100 });
  return data.some((row) => ['*', 'crm.counsellor', 'crm.pronto'].includes(row.permission));
}

export function partnerResponseSummary(value) {
  const response = String(value || '');
  try {
    const parsed = JSON.parse(response);
    if (typeof parsed === 'string') return parsed.slice(0, 500);
    const detail = parsed?.message || parsed?.error || parsed?.status || parsed?.response;
    return typeof detail === 'string' ? detail.slice(0, 500) : 'Response recorded';
  } catch {
    return /^\s*</.test(response) ? 'Response recorded' : response.slice(0, 500);
  }
}

function hideCredentials(result) {
  const strip = (row) => {
    if (!row || typeof row !== 'object') return row;
    const clean = { ...row };
    for (const field of ['secret_key', 'auth_header_value', 'custom_headers']) {
      if (field in clean) clean[field] = field === 'custom_headers' ? {} : '';
    }
    if (clean.api_url) {
      try {
        const endpoint = new URL(clean.api_url);
        endpoint.search = '';
        endpoint.hash = '';
        clean.api_url = endpoint.href;
      } catch { clean.api_url = ''; }
    }
    if (clean.column_mapping) {
      let mapping = clean.column_mapping;
      if (typeof mapping === 'string') {
        try { mapping = JSON.parse(mapping); } catch { mapping = {}; }
      }
      clean.column_mapping = redactPartnerMapping(mapping);
    }
    if (clean.default_values) {
      let defaults = clean.default_values;
      if (typeof defaults === 'string') {
        try { defaults = JSON.parse(defaults); } catch { defaults = {}; }
      }
      clean.default_values = defaults && typeof defaults === 'object' && !Array.isArray(defaults)
        ? Object.fromEntries(Object.entries(defaults).filter(([key]) => !sensitivePartnerField(key))) : {};
    }
    if (clean.field_options) {
      let options = clean.field_options;
      if (typeof options === 'string') {
        try { options = JSON.parse(options); } catch { options = {}; }
      }
      clean.field_options = options && typeof options === 'object' && !Array.isArray(options)
        ? Object.fromEntries(Object.entries(options).filter(([key]) => !sensitivePartnerField(key))) : {};
    }
    return clean;
  };
  return { ...result, data: Array.isArray(result.data) ? result.data.map(strip) : strip(result.data) };
}

function hideLeadSecrets(result, showNameAndEmail = false) {
  const strip = (row) => {
    if (!row || typeof row !== 'object') return row;
    const email = String(row.email || '').trim().toLowerCase();
    const mobile = String(row.mobile || '').replace(/\D/g, '').slice(-10);
    const identity = email && mobile.length === 10
      ? { contact_identity: createHash('sha256').update(`${email}|${mobile}`).digest('hex') } : {};
    const safe = { ...row, ...identity };
    if ('api_response' in safe) {
      safe.api_response = partnerResponseSummary(safe.api_response);
    }
    return row.extra_data && typeof row.extra_data === 'object'
      ? { ...safe, extra_data: Object.fromEntries(Object.entries(row.extra_data)
        .filter(([key]) => !/(?:api.?key|access.?key|secret|token|password|authorization|(?:^|[_-])key(?:$|[_-]))/i.test(key))) }
      : safe;
  };
  const visible = (row) => {
    if (!row) return row;
    const masked = maskContactData(strip(row));
    return showNameAndEmail ? { ...masked, name: row.name, email: row.email } : masked;
  };
  return { ...result, data: Array.isArray(result.data) ? result.data.map(visible) : visible(result.data) };
}

export async function userRecords(db, user, input) {
  if (await prontoOnly(db, user) && ((input?.action || 'select') !== 'select' || !['user_permissions', 'profiles'].includes(input?.table))) forbidden();
  // Cancellation must use the authenticated, confirmed and audited control endpoint.
  if (input?.table==='upload_batches' && ['insert','update','upsert'].includes(input.action) &&
      (Array.isArray(input.values)?input.values:[input.values]).some(row=>row &&
        (row.status==='cancelled' || [true,1,'true','1'].includes(row.is_cancelled) ||
        ['cancelled_at','cancelled_by','cancelled_by_email','cancellation_reason'].some(key=>Object.hasOwn(row,key))))) forbidden();
  // A safety pause can only be lifted by the discussion-recording control endpoint.
  if (input?.table === 'upload_batches' && input.action === 'update' &&
      (input.values?.status === 'processing' || input.values?.is_paused === false)) {
    const id = input.filters?.find((filter) => filter.field === 'id' && filter.op === 'eq')?.value;
    if (!id) forbidden();
    const { data: batch } = await executeRecords(db, { table: 'upload_batches', select: 'safety_pause_reason',
      filters: [{ field: 'id', op: 'eq', value: id }], single: true });
    if (batch?.safety_pause_reason) {
      const error = new Error('This batch has a safety pause. Record who you discussed this with before continuing.');
      error.status = 409;
      throw error;
    }
  }
  if (isAdmin(user)) {
    if (['leads', 'inbound_leads'].includes(input?.table) &&
        (input?.action === 'delete' || ['update', 'upsert'].includes(input?.action) &&
          (Array.isArray(input.values) ? input.values : [input.values]).some((row) =>
            Object.prototype.hasOwnProperty.call(row || {}, 'deleted_at')))) forbidden();
    if (input?.table === 'upload_batches' && input.action === 'insert') {
      const values = Array.isArray(input.values) ? input.values : [input.values];
      if (values.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) forbidden();
      return executeRecords(db, { ...input, values: values.map((row) => ({ ...row, user_id: user.id })) });
    }
    return executeRecords(db, input);
  }
  if (!input || typeof input !== 'object') forbidden();
  const query = { ...input, filters: [...(input.filters || [])] };
  const action = query.action || 'select';
  if (action === 'select') {
    if (query.table === 'inbound_leads' || query.table === 'leads') {
      query.filters.push({ field: 'deleted_at', op: 'is', value: null });
      return hideLeadSecrets(await executeRecords(db, query), await canUpload(db, user));
    }
    if (CONFIG_READ.has(query.table)) {
      const result = await executeRecords(db, query);
      return query.table === 'universities' ? hideCredentials(result) : result;
    }
    if (query.table === 'app_settings') {
      query.filters.push({ field: 'key', op: 'eq', value: 'rate_limit_config' });
      return executeRecords(db, query);
    }
    const owner = OWN_READ.get(query.table);
    if (!owner) forbidden();
    if (query.table !== 'upload_batches') query.filters.push({ field: owner, op: 'eq', value: user.id });
    const result = await executeRecords(db, query);
    if (query.table === 'api_logs') {
      const strip = (row) => row && { ...row, lead_data: null, response: partnerResponseSummary(row.response) };
      return { ...result, data: maskContactData(Array.isArray(result.data) ? result.data.map(strip) : strip(result.data)) };
    }
    if (query.table === 'upload_batches') {
      const safe = (row) => row && Object.fromEntries(Object.entries(row)
        .filter(([field]) => !['api_config', 'csv_data'].includes(field)));
      const maskBatch = (row) => {
        if (!row) return row;
        const masked = maskContactData(safe(row));
        // Staff cancellation identity is audit metadata, not student contact data.
        if (row.cancelled_by_email) masked.cancelled_by_email = row.cancelled_by_email;
        return masked;
      };
      return { ...result, data: Array.isArray(result.data) ? result.data.map(maskBatch) : maskBatch(result.data) };
    }
    return result;
  }
  if (!await canUpload(db, user)) forbidden();
  if (query.table !== 'upload_batches') forbidden();
  if (action === 'insert') {
    const values = Array.isArray(query.values) ? query.values : [query.values];
    if (values.length > 100 || values.some((row) => !row || row.user_id && row.user_id !== user.id)) forbidden();
    query.values = values.map((row) => ({ ...row, user_id: user.id }));
    return executeRecords(db, query);
  }
  if (action === 'update' && query.values && Object.keys(query.values).every((key) => BATCH_WRITES.has(key))) {
    query.filters.push({ field: 'user_id', op: 'eq', value: user.id });
    return executeRecords(db, query);
  }
  forbidden();
}

export async function requireOwnedBatch(db, user, batchId) {
  const { data: batch } = await executeRecords(db, { table: 'upload_batches', select: 'id, user_id', single: true,
    filters: [{ field: 'id', op: 'eq', value: batchId }] });
  if (!batch || !isAdmin(user) && batch.user_id !== user.id) forbidden();
  return batch;
}
