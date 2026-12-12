import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesInboundRule } from './inbound-routing.mjs';

const lead = { city: 'New Delhi', state: 'Delhi', course: 'MBA', source: 'Meta Ads' };

test('a rule without conditions routes every new lead', () => {
  assert.equal(matchesInboundRule({ conditions: [] }, lead, {}), true);
});

test('all and any conditions support city, state, and course', () => {
  const conditions = [
    { field: 'city', operator: 'contains', value: 'Delhi' },
    { field: 'course', operator: 'is', value: 'B.Tech' },
  ];
  assert.equal(matchesInboundRule({ conditions, match_mode: 'all' }, lead, {}), false);
  assert.equal(matchesInboundRule({ conditions, match_mode: 'any' }, lead, {}), true);
});

test('a rule can match a custom nested incoming field', () => {
  const rule = { conditions: [{ field: 'ad.setName', operator: 'starts_with', value: 'Summer' }] };
  assert.equal(matchesInboundRule(rule, lead, { lead: { ad: { setName: 'Summer 2026' } } }), true);
});

test('routing uses the renamed source, medium, and campaign sent to universities', () => {
  const incoming = { source: 'Facebook Lead Ads', campaign: 'JEE_Main_27_CityWise_23Nov' };
  const normalized = { ...incoming, leadSource: 'DMF100', leadMedium: 'DC', leadCampaign: 'DJESC100' };
  const conditions = [
    { field: 'source', operator: 'is', value: 'DMF100' },
    { field: 'medium', operator: 'is', value: 'DC' },
    { field: 'campaign', operator: 'is', value: 'DJESC100' },
  ];
  assert.equal(matchesInboundRule({ conditions, match_mode: 'all' }, normalized, { lead: incoming }), true);
  assert.equal(matchesInboundRule({ conditions: [{ field: 'campaign', operator: 'is', value: incoming.campaign }] },
    normalized, { lead: incoming }), false);
  assert.equal(matchesInboundRule({ conditions: [], exclude_conditions: conditions.slice(2) },
    normalized, { lead: incoming }), false);
});

test('an incomplete or invalid condition never matches', () => {
  assert.equal(matchesInboundRule({ conditions: [{ field: 'city', operator: 'contains', value: '' }] }, lead, {}), false);
  assert.equal(matchesInboundRule({ conditions: [{ field: 'city', operator: 'bogus', value: 'Delhi' }] }, lead, {}), false);
});

test('any exclusion blocks an otherwise matching rule, including one for every lead', () => {
  const exclude_conditions = [
    { field: 'source', operator: 'is', value: 'Website' },
    { field: 'campaign', operator: 'contains', value: 'unattributed' },
  ];
  assert.equal(matchesInboundRule({ conditions: [], exclude_conditions }, { source: 'Website' }, {}), false);
  assert.equal(matchesInboundRule({ conditions: [], exclude_conditions },
    { source: 'Meta', campaign: 'Meta (unattributed)' }, {}), false);
  assert.equal(matchesInboundRule({ conditions: [], exclude_conditions },
    { source: 'Meta', campaign: 'DJE100' }, {}), true);
  assert.equal(matchesInboundRule({ conditions: [], exclude_conditions: [{ field: 'source', operator: 'is', value: '' }] },
    { source: 'Meta' }, {}), true);
});
