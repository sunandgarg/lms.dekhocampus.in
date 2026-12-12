import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyConnectionSource, applyFacebookDefaults } from './generic-inbound.mjs';

test('Facebook intake defaults to DMF100 and DMC without overriding explicit labels', () => {
  const lead = { source: 'Facebook Lead Ads' };
  const data = { leadSource: lead.source, leadMedium: 'paid' };
  applyFacebookDefaults(lead, data, 'Facebook Lead Ads', '950588674803179');
  assert.deepEqual([lead.source, data.leadSource, data.leadMedium], ['DMF100', 'DMF100', 'DMC']);
  const custom = { source: 'Custom' };
  const customData = { leadSource: 'Custom', leadMedium: 'DC' };
  applyFacebookDefaults(custom, customData, 'Facebook Lead Ads', '950588674803179');
  assert.deepEqual([custom.source, customData.leadMedium], ['Custom', 'DC']);
  const other = { source: 'Facebook Lead Ads' };
  const otherData = { leadSource: other.source, leadMedium: 'paid' };
  applyFacebookDefaults(other, otherData, 'Facebook Lead Ads', '1234567890');
  assert.deepEqual([other.source, otherData.leadMedium], ['Facebook Lead Ads', 'paid']);
});

test('website intake shows Website while retaining previously mapped DMF100', () => {
  for (const [source, connection, expected] of [
    ['site_link', { website_source: true }, 'Website'],
    ['DMF100', { website_source: true }, 'DMF100'],
    ['site_link', { website_source: false }, 'site_link'],
  ]) {
    const lead = { source };
    const leadData = { leadSource: source };
    applyConnectionSource(lead, leadData, connection);
    assert.equal(lead.source, expected);
    assert.equal(leadData.leadSource, expected);
  }
});

test('Website campaigns use DORG100 without changing Meta campaigns', () => {
  const website = { source: 'site_link', campaign: 'JEE_MAIN_2027_10nov' };
  const websiteData = { leadSource: website.source, leadMedium: 'paid', leadCampaign: website.campaign };
  applyConnectionSource(website, websiteData, { website_source: true });
  assert.deepEqual([website.source, websiteData.leadMedium, website.campaign, websiteData.leadCampaign],
    ['Website', 'paid', 'DORG100', 'DORG100']);

  const meta = { source: 'DMF100', campaign: 'JEE_MAIN_2027_10nov' };
  const metaData = { leadSource: meta.source, leadMedium: 'DC', leadCampaign: meta.campaign };
  applyConnectionSource(meta, metaData, { website_source: true });
  assert.equal(meta.campaign, 'JEE_MAIN_2027_10nov');
});

test('only Website + meta + design changes medium to design', () => {
  for (const [source, medium, campaign, connection, expected] of [
    ['site_link', 'meta', 'design', { website_source: true }, 'design'],
    ['site_link', 'meta', 'other', { website_source: true }, 'meta'],
    ['DMF100', 'meta', 'design', { website_source: true }, 'meta'],
    ['site_link', 'meta', 'design', { website_source: false }, 'meta'],
  ]) {
    const lead = { source, campaign };
    const leadData = { leadSource: source, leadMedium: medium };
    applyConnectionSource(lead, leadData, connection);
    assert.equal(leadData.leadMedium, expected);
  }
});

test('only marked DekhoCampus Meta campaigns use DC medium', () => {
  for (const [medium, marked, expected] of [
    ['DJE100', true, 'DC'], ['DJESC100', true, 'DC'], ['DAV100', true, 'DC'],
    ['design', true, 'DC'], ['DDG100', true, 'DC'],
    ['paid', true, 'paid'], ['DJE100', false, 'DJE100'],
  ]) {
    const lead = { source: 'DMF100', campaign: medium };
    const leadData = { leadSource: lead.source, leadMedium: medium };
    applyConnectionSource(lead, leadData, { dc_meta_medium: marked });
    assert.equal(leadData.leadMedium, expected);
  }
});

test('missing attribution uses DORG100 for Website and an honest Meta label', () => {
  const website = { source: 'site_link', campaign: '' };
  const websiteData = { leadSource: 'site_link', leadMedium: '', leadCampaign: '' };
  applyConnectionSource(website, websiteData, { website_source: true });
  assert.deepEqual([website.source, websiteData.leadMedium, website.campaign],
    ['Website', 'Website', 'DORG100']);
  assert.equal(websiteData.leadCampaign, website.campaign);

  const meta = { source: 'DMF100', campaign: '' };
  const metaData = { leadSource: 'DMF100', leadMedium: '', leadCampaign: '' };
  applyConnectionSource(meta, metaData, { dc_meta_medium: true });
  assert.deepEqual([metaData.leadMedium, meta.campaign, metaData.leadCampaign],
    ['DC', 'Meta (unattributed)', 'Meta (unattributed)']);
});
