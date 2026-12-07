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
