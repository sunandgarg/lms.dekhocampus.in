import test from 'node:test';
import assert from 'node:assert/strict';
import { workflowValues } from './crm-lead-ops.mjs';
import { publicFormDefinition } from './crm-public-form.mjs';

test('CRM workflow rules require supported trigger, condition, action and delay', () => {
  const rule = { name: ' New enquiry ', action: 'follow_up', trigger: 'lead_created',
    condition_field: 'city', condition_value: 'Delhi', task_title: 'Call applicant', delay_minutes: 10 };
  assert.equal(workflowValues(rule).name, 'New enquiry');
  assert.equal(workflowValues(rule).delay_minutes, 10);
  assert.throws(() => workflowValues({ ...rule, trigger: 'arbitrary' }), /trigger/);
  assert.throws(() => workflowValues({ ...rule, condition_field: 'created_by' }), /filter/);
  assert.throws(() => workflowValues({ ...rule, action: 'assign' }), /counsellor/);
  assert.throws(() => workflowValues({ ...rule, delay_minutes: 60_000 }), /delay/);
});

test('only published, active forms with contact fields can be shown publicly', () => {
  const fields = [
    { name: 'name', type: 'text', label: 'Student', required: true, internal_value: 'private' },
    { name: 'mobile', type: 'phone', required: true },
  ];
  const form = { name: 'Enquiry', is_active: true, form_config: { public_enabled: true, fields }, created_by: 'internal' };
  const definition = publicFormDefinition(form);
  assert.deepEqual(Object.keys(definition), ['name', 'description', 'fields']);
  assert.equal(definition.fields[0].internal_value, undefined);
  assert.throws(() => publicFormDefinition({ ...form, is_active: false }), /unavailable/);
  assert.throws(() => publicFormDefinition({ ...form, form_config: { fields } }), /unavailable/);
  assert.throws(() => publicFormDefinition({ ...form, form_config: { ...form.form_config,
    fields: [...fields, { name: 'file', type: 'file' }] } }), /unavailable/);
  assert.throws(() => publicFormDefinition({ ...form, form_config: { ...form.form_config, fields: fields.slice(0, 1) } }), /unavailable/);
});
