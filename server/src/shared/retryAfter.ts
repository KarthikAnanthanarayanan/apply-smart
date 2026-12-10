// A Retry-After header in milliseconds: seconds ("7") or an HTTP date. Null when it's missing or unreadable.
export function retryAfterHeaderMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_WAIT_MS = 60_000;

// The backoff for this attempt (2s, 4s, 8s...), or longer when the server's Retry-After asks for it, up to a minute.
// Null when Retry-After asks for more than that: the request isn't retried now, and the next night tries it again.
export function retryWaitMs(attempt: number, retryAfterMs: number | null): number | null {
  if ((retryAfterMs ?? 0) > MAX_RETRY_WAIT_MS) return null;
  return Math.min(Math.max(FIRST_RETRY_MS * 2 ** attempt, retryAfterMs ?? 0), MAX_RETRY_WAIT_MS);
}
