const DAILY = /\b(?:daily|per\s+day|for\s+(?:the\s+)?day|for\s+today|today(?:'s)?|24\s*h(?:ours?)?)\b[^\n]{0,80}\b(?:limit|quota|cap)\b|\b(?:limit|quota|cap)\b[^\n]{0,80}\b(?:daily|per\s+day|for\s+(?:the\s+)?day|for\s+today|today(?:'s)?|24\s*h(?:ours?)?)\b/i;
const SHORT_WINDOW = /\b(?:per|in|every|\/|within)\s*\d*\s*(?:seconds?|secs?|s|minutes?|mins?|m)\b|\b\d+\s*(?:seconds?|secs?|minutes?|mins?)\s*(?:window|limit)\b/i;
const THROTTLE = /\b(?:rate\s*limit|too\s+many\s+requests|throttl(?:e|ed|ing)|requests?\s*(?:per|in|every)\s*\d+\s*(?:seconds?|secs?|minutes?|mins?)|\d+\s*(?:requests?|leads?)\s*(?:per|in|every)\s*\d+\s*(?:seconds?|secs?|minutes?|mins?))\b/i;

export function isDailyLimit(message) {
  return DAILY.test(String(message || ''));
}

export function isShortRateLimit(httpStatus, message) {
  const body = String(message || '');
  if (isDailyLimit(body)) return false;
  return Number(httpStatus) === 429 || THROTTLE.test(body) ||
    (SHORT_WINDOW.test(body) && /\b(?:limit|quota|cap|requests?|leads?)\b/i.test(body));
}

export function rateLimitDelayMs(message, retryAfter) {
  const header = String(retryAfter || '').trim();
  const headerSeconds = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : NaN;
  const headerDate = Date.parse(header);
  const text = String(message || '');
  const window = /\b(?:in|every|per|within)\s*(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m)\b/i.exec(text);
  const windowMs = window ? Number(window[1]) * (/^m/i.test(window[2]) ? 60_000 : 1_000) : 10_000;
  const delay = Number.isFinite(headerSeconds) ? headerSeconds * 1_000 :
    Number.isFinite(headerDate) ? headerDate - Date.now() : windowMs;
  return Math.min(300_000, Math.max(1_000, Math.ceil(delay + 1_000)));
}
