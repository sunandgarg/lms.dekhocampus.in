import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDailyLimit, isShortRateLimit, rateLimitDelayMs } from './partner-rate-limit.mjs';

test('short partner rate windows are retryable, but daily caps are not', () => {
  for (const message of ['Rate limit exceeded: 15 leads in 5 sec', '75 requests in 5 seconds',
    'Too many requests', '{"message":"Rate limit reached"}']) {
    assert.equal(isShortRateLimit(429, message), true, message);
    assert.equal(isDailyLimit(message), false, message);
  }
  assert.equal(isShortRateLimit(200, '{"message":"Rate limit: 15 in 5 sec"}'), true);
  assert.equal(isShortRateLimit(429, '{"message":"Daily limit exhausted"}'), false);
  assert.equal(isDailyLimit('Daily limit exhausted'), true);
  assert.equal(isShortRateLimit(429, 'Lead limit exhausted for the day'), false);
});

test('partner wait headers and short windows produce bounded retry delays', () => {
  assert.equal(rateLimitDelayMs('15 in 5 sec'), 6_000);
  assert.equal(rateLimitDelayMs('Too many requests', '8'), 9_000);
  assert.equal(rateLimitDelayMs('Too many requests', '999'), 300_000);
});
