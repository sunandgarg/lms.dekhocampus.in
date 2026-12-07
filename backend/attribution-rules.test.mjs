import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyAttributionRules } from './attribution-rules.mjs';

test('rewrites matched incoming attribution for storage and delivery', () => {
  const lead = { source: 'Facebook Leads', campaign: 'Original ad' };
  const leadData = { leadSource: lead.source, leadMedium: 'Paid', leadCampaign: lead.campaign };
  applyAttributionRules(lead, leadData, [{ enabled: true,
    match: { source: 'facebook leads', medium: 'paid', campaign: '' },
    set: { source: 'Meta', medium: 'CPC', campaign: 'Admissions 2026' } }]);
  assert.deepEqual(lead, { source: 'Meta', campaign: 'Admissions 2026' });
  assert.equal(leadData.leadSource, 'Meta');
  assert.equal(leadData.leadMedium, 'CPC');
  assert.equal(leadData.leadCampaign, 'Admissions 2026');
});

test('ignores empty and unmatched rules and applies only the first match', () => {
  const lead = { source: 'Google', campaign: 'Original' };
  const leadData = { leadSource: 'Google', leadMedium: 'organic', leadCampaign: 'Original' };
  applyAttributionRules(lead, leadData, [
    { match: {}, set: { source: 'Wrong' } },
    { match: { source: 'Facebook' }, set: { source: 'Wrong' } },
    { match: { source: 'Google' }, set: { campaign: 'Search' } },
    { match: { source: 'Google' }, set: { campaign: 'Wrong' } },
  ]);
  assert.deepEqual(lead, { source: 'Google', campaign: 'Search' });
  assert.equal(leadData.leadCampaign, 'Search');
});

test('independent labels use original incoming values and first matching value per field', () => {
  const lead = { source: 'fb', campaign: 'ad-1' };
  const leadData = { leadSource: 'fb', leadMedium: 'paid', leadCampaign: 'ad-1' };
  applyAttributionRules(lead, leadData, [
    { match: { source: 'fb' }, set: { source: 'Facebook' } },
    { match: { medium: 'paid' }, set: { medium: 'Advertising' } },
    { match: { campaign: 'ad-1' }, set: { campaign: 'Admissions' } },
    { match: { source: 'fb' }, set: { source: 'Wrong' } },
  ]);
  assert.deepEqual(lead, { source: 'Facebook', campaign: 'Admissions' });
  assert.deepEqual(leadData, { leadSource: 'Facebook', leadMedium: 'Advertising', leadCampaign: 'Admissions' });
});

test('a source, medium and campaign combination wins over a broad source rename', () => {
  const lead = { source: 'Facebook Lead Ads', campaign: 'Admissions' };
  const leadData = { leadSource: lead.source, leadMedium: 'paid', leadCampaign: lead.campaign };
  applyAttributionRules(lead, leadData, [
    { match: { source: 'Facebook Lead Ads' }, set: { source: 'Meta' } },
    { match: { source: 'Facebook Lead Ads', medium: 'paid', campaign: 'Admissions' },
      set: { source: 'Special campaign', medium: 'CPC', campaign: 'December intake' } },
  ]);
  assert.deepEqual(lead, { source: 'Special campaign', campaign: 'December intake' });
  assert.equal(leadData.leadMedium, 'CPC');
});

test('specific campaign code wins over broad JEE match while Facebook source keeps its own code', () => {
  const lead = { source: 'Facebook Lead Ads', campaign: 'JEE_Main_27_CityWise_23Nov' };
  const leadData = { leadSource: lead.source, leadMedium: 'paid', leadCampaign: lead.campaign };
  applyAttributionRules(lead, leadData, [
    { match: { campaign: 'JEE_Main_27_CityWise_23Nov' }, set: { medium: 'DJESC100', campaign: 'DJESC100' } },
    { match: { campaign: '*jee*' }, set: { medium: 'DJE100', campaign: 'DJE100' } },
    { match: { source: 'Facebook Lead Ads' }, set: { source: 'DMF100' } },
  ]);
  assert.deepEqual(lead, { source: 'DMF100', campaign: 'DJESC100' });
  assert.equal(leadData.leadMedium, 'DJESC100');
});

test('contains matches cover new JEE and Aviation labels', () => {
  for (const [source, campaign, code] of [
    ['Facebook Lead Ads', 'JEE_New_Campaign', 'DJE100'],
    ['aviation_course_page', '', 'DAV100'],
  ]) {
    const lead = { source, campaign };
    const leadData = { leadSource: source, leadMedium: 'paid', leadCampaign: campaign };
    applyAttributionRules(lead, leadData, [
      { match: { campaign: '*jee*' }, set: { medium: 'DJE100', campaign: 'DJE100' } },
      { match: { source: '*aviation*' }, set: { medium: 'DAV100', campaign: 'DAV100' } },
    ]);
    assert.equal(lead.campaign, code);
    assert.equal(leadData.leadMedium, code);
  }
});
