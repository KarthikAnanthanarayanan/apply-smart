// A Retry-After header in milliseconds: seconds ("7") or an HTTP date. Null when it's missing or unreadable.
export function retryAfterHeaderMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}
