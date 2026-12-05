import { executeRecords } from './records.mjs';
import { publicFormDefinition } from './crm-public-form.mjs';
import { intakeIdentity } from './crm-intake.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedFields = new Set(['', 'source', 'course', 'city', 'stage_id']);
const supportedTriggers = new Set(['lead_created', 'stage_changed']);
const supportedActions = new Set(['assign', 'follow_up']);
const idFilter = (value) => [{ field: 'id', op: 'eq', value }];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function clean(value, max, label) {
  if (value != null && typeof value !== 'string') fail('Invalid ' + label);
  const result = (value || '').trim();
  if (result.length > max) fail(label + ' is too long');
  return result;
}

export function workflowValues(input) {
  const name = clean(input.name, 100, 'Rule name');
  const condition_field = input.condition_field ?? '';
  const condition_value = condition_field ? clean(input.condition_value, 200, 'Filter value') : '';
  const delay_minutes = Number(input.delay_minutes ?? 0);
  if (!name || !supportedTriggers.has(input.trigger) || !supportedActions.has(input.action)) fail('Set a name, trigger and action');
  if (!allowedFields.has(condition_field) || condition_field && !condition_value ||
      condition_field === 'stage_id' && !uuid.test(condition_value)) fail('Choose a valid workflow filter');
  if (!Number.isInteger(delay_minutes) || delay_minutes < 0 || delay_minutes > 43200) fail('Use a delay between 0 and 43,200 minutes');
  const assignee_id = input.assignee_id || null;
  const task_title = input.action === 'follow_up' ? clean(input.task_title, 200, 'Task title') : '';
  if (assignee_id && !uuid.test(assignee_id)) fail('Choose a valid counsellor');
  if (input.action === 'assign' && !assignee_id) fail('Choose a counsellor for this assignment');
  if (input.action === 'follow_up' && !task_title) fail('Enter a follow-up title');
  return { name, trigger: input.trigger, action: input.action, condition_field, condition_value,
    delay_minutes, assignee_id, task_title };
}

async function record(db, table, id) {
  return (await executeRecords(db, { table, filters: idFilter(id), single: true })).data;
}

async function lockRecord(db, table, id) {
  const [rows] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND id = ? FOR UPDATE', [table, id]);
  return rows[0]?.data;
}

async function transaction(db, work) {
  const connection = await db.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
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

async function activeMember(db, id) {
  const member = await lockRecord(db, 'team_members', id);
  if (!member?.is_active) fail('The selected counsellor is inactive or unavailable');
  return member;
}

async function contactActivity(db, user, contact, type, title, description, metadata = {}) {
  await executeRecords(db, { table: 'crm_activities', action: 'insert', values: {
    contact_id: contact.id, type, title, description, metadata, created_by: user.id,
  } });
}

async function changeContact(db, user, contact, action, value, member, stage, reason) {
  if (action === 'stage' && (contact.stage_id || null) !== value) {
    await executeRecords(db, { table: 'crm_contacts', action: 'update', filters: idFilter(contact.id), values: { stage_id: value } });
    await contactActivity(db, user, contact, 'stage_change', 'Pipeline stage changed', stage?.name || 'Unassigned', { stage_id: value });
    return true;
  }
  if (action === 'assign' && (contact.assigned_to || null) !== value) {
    if (member?.max_leads > 0) {
      const [[total]] = await db.execute("SELECT COUNT(*) AS count FROM lms_records WHERE collection = 'crm_contacts' AND data->>'$.assigned_to' = ?", [member.id]);
      if (Number(total.count) >= member.max_leads) fail('The selected counsellor has reached their lead limit', 409);
    }
    await executeRecords(db, { table: 'crm_contacts', action: 'update', filters: idFilter(contact.id), values: { assigned_to: value } });
    await executeRecords(db, { table: 'lead_assignment_history', action: 'insert', values: {
      contact_id: contact.id, assigned_from: contact.assigned_to || null, assigned_to: value, reason,
    } });
    await contactActivity(db, user, contact, 'assignment', member ? 'Assigned to ' + member.full_name : 'Assignment removed', reason);
    return true;
  }
  return false;
}

export async function crmLeadOps(db, user, input) {
  if (!input || typeof input !== 'object') fail('Invalid CRM request');
  if (input.action === 'log_contact_activity') {
    if (!uuid.test(input.id) || !['call', 'email', 'sms', 'whatsapp', 'note'].includes(input.channel)) fail('Choose a valid lead and channel');
    const notes = clean(input.notes, 3000, 'Notes');
    const outcome = clean(input.outcome, 100, 'Outcome');
    const duration = input.duration == null ? null : Number(input.duration);
    if (duration !== null && (!Number.isInteger(duration) || duration < 0 || duration > 1440)) fail('Enter a valid call duration');
    const followUp = input.due ? new Date(input.due) : null;
    if (followUp && (!Number.isFinite(+followUp) || +followUp <= Date.now())) fail('Choose a future follow-up date');
    return transaction(db, async (connection) => {
      const contact = await lockRecord(connection, 'crm_contacts', input.id);
      if (!contact) fail('Lead not found', 404);
      const titles = { call: 'Call logged', email: 'Email logged', sms: 'SMS logged', whatsapp: 'WhatsApp logged', note: 'Counsellor note' };
      await executeRecords(connection, { table: 'crm_activities', action: 'insert', values: {
        contact_id: contact.id, type: input.channel, title: titles[input.channel], created_by: user.id,
        description: notes || null, outcome: outcome || null, duration_minutes: duration,
        metadata: followUp ? { next_follow_up: followUp.toISOString() } : {},
      } });
      if (input.channel !== 'note') await executeRecords(connection, { table: 'crm_contacts', action: 'update',
        filters: idFilter(contact.id), values: { last_contacted_at: new Date().toISOString(),
          ...(followUp ? { next_follow_up: followUp.toISOString() } : {}) } });
      if (followUp) await executeRecords(connection, { table: 'crm_tasks', action: 'insert', values: {
        contact_id: contact.id, assigned_to: contact.assigned_to || null, title: 'Follow up with ' + contact.name,
        due_date: followUp.toISOString(), status: 'pending', priority: 'medium', type: 'follow_up', created_by: user.id,
      } });
      return { saved: true };
    });
  }
  if (input.action === 'create_contacts') {
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 100) fail('Add between 1 and 100 leads at a time');
    const rows = input.rows.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) fail('Invalid lead');
      const name = clean(row.name, 255, 'Name');
      const email = clean(row.email, 254, 'Email');
      const mobile = clean(row.mobile, 24, 'Mobile');
      if (!name || email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          mobile && (!/^\+?[\d ().-]+$/.test(mobile) || !/^\d{7,15}$/.test(mobile.replace(/\D/g, '')))) fail('Enter valid contact details');
      const identity = intakeIdentity({ email, mobile });
      if (!identity) fail('Enter an email or mobile number');
      if ([row.university_id, row.stage_id].some(id => id && !uuid.test(id))) fail('Choose a valid university and stage');
      const values = { id: identity.id, name, email: identity.email || null, mobile: identity.mobile || null,
        university_id: row.university_id || null, stage_id: row.stage_id || null, priority: 'medium',
        ...Object.fromEntries(['source', 'course', 'specialization', 'city', 'state'].map(field => [field, clean(row[field], 255, field) || null])),
      };
      return { identity, values };
    });
    return transaction(db, async (connection) => {
      let created = 0;
      const stageIds = [...new Set(rows.map(row => row.values.stage_id).filter(Boolean))].sort();
      for (const id of stageIds) if (!await lockRecord(connection, 'pipeline_stages', id)) fail('Pipeline stage not found');
      for (const id of [...new Set(rows.map(row => row.values.university_id).filter(Boolean))]) {
        if (!await record(connection, 'universities', id)) fail('University not found');
      }
      for (const { identity, values } of rows.sort((a, b) => a.identity.id.localeCompare(b.identity.id))) {
        const [[existing]] = await connection.execute(`SELECT id FROM lms_records WHERE collection = 'crm_contacts'
          AND ${identity.email ? 'record_email = ?' : "COALESCE(record_email, '') IN ('', 'null')"}
          AND ${identity.mobile ? "RIGHT(REGEXP_REPLACE(record_mobile, '[^0-9]', ''), 10) = ?" : "COALESCE(record_mobile, '') IN ('', 'null')"}
          LIMIT 1`, [identity.email, identity.mobile].filter(Boolean));
        if (existing) continue;
        const now = new Date().toISOString();
        const [result] = await connection.execute(`INSERT IGNORE INTO lms_records (collection, id, data)
          VALUES ('crm_contacts', ?, ?)`, [values.id, JSON.stringify({ ...values, created_at: now, updated_at: now })]);
        if (result.affectedRows) {
          await contactActivity(connection, user, values, 'system', 'Lead added in CRM', values.source);
          created++;
        }
      }
      return { created, duplicates: rows.length - created };
    });
  }
  if (input.action === 'save_capture_form') {
    if (input.id && !uuid.test(input.id)) fail('Choose a valid capture form');
    const name = clean(input.name, 150, 'Form name');
    const description = clean(input.description, 1000, 'Description');
    const universityId = input.university_id || null;
    if (!name || universityId && !uuid.test(universityId) || !Array.isArray(input.fields) || input.fields.length > 20 ||
      typeof input.public_enabled !== 'boolean' || typeof input.is_active !== 'boolean') fail('Enter valid form details');
    const schema = publicFormDefinition({ name, description, is_active: true,
      form_config: { fields: input.fields, public_enabled: true } });
    return transaction(db, async (connection) => {
      const existing = input.id ? await lockRecord(connection, 'lead_capture_forms', input.id) : null;
      if (input.id && !existing) fail('Capture form not found', 404);
      if (universityId && !await record(connection, 'universities', universityId)) fail('University not found');
      const result = await executeRecords(connection, { table: 'lead_capture_forms',
        action: existing ? 'update' : 'insert', filters: existing ? idFilter(existing.id) : undefined,
        single: true, returnRows: true, values: { name, description, university_id: universityId,
          form_config: { ...existing?.form_config, fields: schema.fields, public_enabled: input.public_enabled },
          is_active: input.is_active, ...(!existing ? { created_by: user.id, submissions_count: 0 } : {}) },
      });
      return { form: result.data };
    });
  }
  if (input.action === 'options') {
    const [[sources], members, settings] = await Promise.all([
      db.execute("SELECT DISTINCT data->>'$.source' AS source FROM lms_records WHERE collection = 'crm_contacts' ORDER BY source"),
      executeRecords(db, { table: 'team_members', select: 'id,full_name', filters: [{ field: 'is_active', op: 'eq', value: true }],
        order: [{ field: 'full_name' }], limit: 1000 }),
      executeRecords(db, { table: 'app_settings', select: 'value', filters: [{ field: 'key', op: 'eq', value: 'lead_sources' }], single: true }),
    ]);
    let configured = null;
    try { configured = JSON.parse(settings.data?.value || 'null'); } catch { /* Imported settings can contain malformed JSON. */ }
    return { sources: sources.map(row => row.source).filter(source => source && source !== 'null'),
      configured_sources: Array.isArray(configured) ? configured.filter(source => typeof source === 'string' && source.trim()) : null,
      members: members.data };
  }
  if (input.action === 'stage' || input.action === 'assign') {
    const ids = input.ids;
    const value = input.value ?? null;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => !uuid.test(id)) ||
      value !== null && !uuid.test(value)) fail('Choose up to 100 valid leads and a destination');
    return transaction(db, async (connection) => {
      const member = input.action === 'assign' && value ? await activeMember(connection, value) : null;
      const stage = input.action === 'stage' && value ? await lockRecord(connection, 'pipeline_stages', value) : null;
      if (input.action === 'stage' && value && !stage) fail('Pipeline stage not found');
      let updated = 0;
      for (const id of [...new Set(ids)].sort()) {
        const contact = await lockRecord(connection, 'crm_contacts', id);
        if (!contact) fail('A selected lead no longer exists', 404);
        if (await changeContact(connection, user, contact, input.action, value, member, stage, 'Manual assignment')) updated++;
      }
      return { updated };
    });
  }
  if (input.action === 'delete_stage') {
    if (!uuid.test(input.id)) fail('Choose a valid stage');
    return transaction(db, async (connection) => {
      const stage = await lockRecord(connection, 'pipeline_stages', input.id);
      if (!stage) fail('Pipeline stage not found', 404);
      if (stage.is_default) fail('Choose a different default stage before deleting this one', 409);
      const [rows] = await connection.execute(
        `SELECT collection FROM lms_records WHERE
        (collection = 'crm_contacts' AND data->>'$.stage_id' = ?) OR
        (collection = 'lead_capture_forms' AND data->>'$.default_stage_id' = ?) OR
        (collection = 'crm_workflow_rules' AND data->>'$.condition_field' = 'stage_id' AND data->>'$.condition_value' = ?) LIMIT 1`,
        [input.id, input.id, input.id]);
      if (rows.length) fail('Move leads and update forms or workflows that use this stage first', 409);
      await executeRecords(connection, { table: 'pipeline_stages', action: 'delete', filters: idFilter(input.id) });
      return { deleted: true };
    });
  }
  if (input.action === 'default_stage') {
    if (!uuid.test(input.id)) fail('Choose a valid stage');
    return transaction(db, async (connection) => {
      const [rows] = await connection.execute("SELECT id, data FROM lms_records WHERE collection = 'pipeline_stages' ORDER BY id FOR UPDATE");
      if (!rows.some(row => row.id === input.id)) fail('Pipeline stage not found', 404);
      for (const row of rows) {
        const is_default = row.id === input.id;
        if (row.data.is_default === is_default) continue;
        await executeRecords(connection, { table: 'pipeline_stages', action: 'update', filters: idFilter(row.id), values: { is_default } });
      }
      return { updated: true };
    });
  }
  if (input.action === 'save_workflow' || input.action === 'toggle_workflow') {
    if (input.id && !uuid.test(input.id)) fail('Invalid workflow');
    return transaction(db, async (connection) => {
      const current = input.id ? await lockRecord(connection, 'crm_workflow_rules', input.id) : null;
      if (input.id && !current) fail('Workflow not found', 404);
      const toggle = input.action === 'toggle_workflow';
      if (toggle && (!current || typeof input.active !== 'boolean')) fail('Choose a workflow status');
      const values = workflowValues(toggle ? current : input.rule ?? {});
      if (values.assignee_id && (!toggle || input.active)) await activeMember(connection, values.assignee_id);
      if (values.condition_field === 'stage_id' && (!toggle || input.active) &&
        !await record(connection, 'pipeline_stages', values.condition_value)) fail('Pipeline stage not found');
      const isActive = toggle ? input.active : !!current?.is_active;
      const activatedAt = isActive && !current?.is_active ? new Date().toISOString() : current?.activated_at || null;
      const result = await executeRecords(connection, {
        table: 'crm_workflow_rules', action: current ? 'update' : 'insert',
        filters: current ? idFilter(current.id) : undefined, single: true, returnRows: true,
        values: { ...values, is_active: isActive, activated_at: activatedAt, created_by: current?.created_by || user.id },
      });
      return { rule: result.data };
    });
  }
  fail('Unknown CRM action');
}

let running = false;

export async function runCrmLeadWorkflows(db) {
  if (running) return;
  running = true;
  try {
    const { data: rules } = await executeRecords(db, { table: 'crm_workflow_rules', filters: [
      { field: 'is_active', op: 'eq', value: true },
    ], limit: 1000 });
    for (const rule of rules) {
      await transaction(db, async (connection) => {
        const current = await lockRecord(connection, 'crm_workflow_rules', rule.id);
        if (!current?.is_active || !current.activated_at) return;
        const values = workflowValues(current);
        const member = values.assignee_id ? await lockRecord(connection, 'team_members', values.assignee_id) : null;
        const stageChange = values.trigger === 'stage_changed';
        const fieldRow = stageChange && values.condition_field === 'stage_id' ? 'e' : 'c';
        const fieldPath = fieldRow === 'e' ? '$.metadata.stage_id' : '$.' + values.condition_field;
        const [events] = await connection.execute(
          `SELECT e.id AS event_id, c.id AS contact_id, LEFT(SHA2(CONCAT(?, e.id), 256), 36) AS run_id
           FROM lms_records e
           JOIN lms_records c ON c.collection = 'crm_contacts' AND c.id = ${stageChange ? "e.data->>'$.contact_id'" : "e.id"}
           LEFT JOIN lms_records r ON r.collection = 'crm_workflow_runs' AND r.id = LEFT(SHA2(CONCAT(?, e.id), 256), 36)
           WHERE e.collection = ? AND r.id IS NULL AND e.created_at > ? AND e.created_at <= ?
           ${stageChange ? "AND e.data->>'$.type' = 'stage_change'" : ''}
           ${values.condition_field ? `AND LOWER(JSON_UNQUOTE(JSON_EXTRACT(${fieldRow}.data, ?))) = LOWER(?)` : ''}
           ORDER BY e.created_at, e.id LIMIT 30`,
          [current.id, current.id, stageChange ? 'crm_activities' : 'crm_contacts',
            new Date(current.activated_at), new Date(Date.now() - values.delay_minutes * 60_000),
            ...(values.condition_field ? [fieldPath, values.condition_value] : [])]);
        for (const event of events) {
          const contact = await lockRecord(connection, 'crm_contacts', event.contact_id);
          if (!contact) continue;
          let errorMessage;
          await connection.query('SAVEPOINT crm_event');
          try {
            if (values.assignee_id && !member?.is_active) fail('The selected counsellor is inactive or unavailable');
            if (values.action === 'assign') {
              await changeContact(connection, { id: current.created_by }, contact, 'assign', values.assignee_id, member, null, current.name);
            } else {
              await executeRecords(connection, { table: 'crm_tasks', action: 'insert', values: {
                contact_id: contact.id, assigned_to: member?.id || contact.assigned_to || null, title: values.task_title,
                description: 'Created by workflow ' + current.name, due_date: new Date().toISOString(),
                status: 'pending', priority: 'medium', type: 'follow_up', created_by: current.created_by,
              } });
              await contactActivity(connection, { id: current.created_by }, contact, 'task', values.task_title, current.name);
            }
          } catch (error) {
            await connection.query('ROLLBACK TO SAVEPOINT crm_event');
            if (!error.status) throw error;
            errorMessage = error.message;
          }
          await executeRecords(connection, { table: 'crm_workflow_runs', action: 'insert', values: {
            id: event.run_id, rule_id: current.id, contact_id: contact.id, contact_name: contact.name,
            event_id: event.event_id, status: errorMessage ? 'failed' : 'completed', error_message: errorMessage || null,
          } });
        }
      });
    }
  } finally {
    running = false;
  }
}
