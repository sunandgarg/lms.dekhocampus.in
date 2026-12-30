import test from 'node:test';
import assert from 'node:assert/strict';
import { universitySendInterval, universityPacingDelay } from './university-rate.mjs';

test('uses the stricter upload minute or five-second rate', () => {
  assert.equal(universitySendInterval({leads_per_minute: 60, leads_per_5_seconds:15}),1000);
  assert.equal(universitySendInterval({leads_per_minute: 100, leads_per_5_seconds:2}),2500);
  assert.equal(universitySendInterval({leads_per_minute: 1}),60000);
});
test('separate batches share last dispatch and changes take effect immediately', () => {
  const u={leads_per_minute:30,last_push_at_ms:10000};
  assert.equal(universityPacingDelay(u,10500),1500);
  assert.equal(universityPacingDelay(u,12000),0);
  assert.equal(universityPacingDelay({...u,leads_per_minute:10},12000),4000);
  assert.equal(universityPacingDelay({leads_per_minute:60,recent_push_at_ms:[9500,10000]},10500),500);
});
