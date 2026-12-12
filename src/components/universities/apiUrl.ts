/** Remove Markdown escapes from URL punctuation without changing the URL's values. */
export function normalizeApiUrl(value: string): string {
  return value.trim().replace(/\\([:/?&=])/g, "$1");
}

export function isValidApiUrl(value: string): boolean {
  const normalized = normalizeApiUrl(value);
  if (!/^https:\/\//i.test(normalized)) return false;
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}
