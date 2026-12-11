import { retryAfterHeaderMs } from "../../../shared/retryAfter.js";

const BASE_DELAY_MS = 2_000; // expo backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;

export function retryDelayMs(attempt: number, retryAfterMs: number | null): number {
  const backoff = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
  return Math.min(Math.max(backoff, retryAfterMs ?? 0), MAX_DELAY_MS);
}

// Retry-After in seconds or as a date, else Gemini's "retryDelay": "23s" from the error body.
export function retryAfterMs(header: string | null, body: string): number | null {
  const fromHeader = retryAfterHeaderMs(header);
  if (fromHeader !== null) return fromHeader;
  const [, delay] = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? [];
  return delay ? Number(delay) * 1000 : null;
}
