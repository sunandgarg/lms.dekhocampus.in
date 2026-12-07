import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyConnectionSource } from './generic-inbound.mjs';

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
