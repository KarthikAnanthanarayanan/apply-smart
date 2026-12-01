import { setTimeout as sleep } from "node:timers/promises";
import { GoogleGenAI } from "@google/genai";
import { readPositiveInt } from "../../../shared/env.js";
import { retryAfterHeaderMs } from "../../../shared/retryAfter.js";
import { isOnDemand, withGeminiSlot } from "../priority.js";

// What embed.ts and generate.ts share: retries, per-minute pacing, and the daily quota and background budget.

// Retries: what happens when Gemini is busy or doesn't answer
const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // exponential backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;
const RETRYABLE_STATUSES = new Set([429, 503]);
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000; // the SDK has no timeout, so a request Gemini never answers would hold its slot forever

const RATE_WINDOW_MS = 60_000;
const ON_DEMAND_SHARE = 0.2; // of each per-minute limit, kept for requests a user is waiting on
const QUOTA_TIME_ZONE = "America/Los_Angeles"; // daily quotas reset at midnight Pacific time

// Generation and embeddings have separate quotas, so running out of one leaves the other working
export type GeminiWork = "generation" | "embedding";

// A kind of work's limits, counted in its own unit: texts for embeddings, requests for generation.
export interface WorkLimits {
  perMinute: number; // Google's per-minute limit; background work leaves ON_DEMAND_SHARE of it for users
  backgroundPerDay: number; // what background work may use a day, leaving the rest of Google's daily limit for users
  fillWindowOnBusy?: boolean; // a rejected request counts against the per-minute limit too, so leave the window to clear
}

// The day's quota for this kind of work is used up. Thrown without calling Gemini until the quota resets.
export class GeminiDailyQuotaError extends Error {
  constructor(
    readonly work: GeminiWork,
    readonly resetsAt: number,
  ) {
    super(`Gemini's daily ${work} quota is used up until ${new Date(resetsAt).toISOString()}`);
  }
}

// Gemini was overloaded (503) or we're over a quota (429)
class GeminiBusyError extends Error {
  readonly daily: boolean; // a per-day quota, which no backoff within the run will clear
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
    body: string,
  ) {
    super(`Gemini returned HTTP ${status}: ${body.slice(0, 300)}`);
    this.daily = status === 429 && isDailyQuota(body);
  }
}

let client: GoogleGenAI | undefined;

// When Google's daily quota resets, once a daily 429 has said it's used up
const quotaResetsAt: Record<GeminiWork, number> = { generation: 0, embedding: 0 };
// What background work has used of its daily budget, and when that count starts again
const backgroundUsed: Record<GeminiWork, { resetsAt: number; count: number }> = {
  generation: { resetsAt: 0, count: 0 },
  embedding: { resetsAt: 0, count: 0 },
};
// What was sent in the last minute, oldest first. Calls wait for room under the per-minute limit instead of being
// rejected, because retrying rejected requests kept the limit full.
const sent: Record<GeminiWork, { at: number; count: number }[]> = { generation: [], embedding: [] };

// Sends count (requests or texts) of work within its limits. A per-minute 429 or a 503 is retried with backoff,
// honouring the wait Gemini asks for. A daily 429 isn't retried: it throws GeminiDailyQuotaError, and so does every
// later call for the same work until the quota resets, without calling Gemini. So does background work past its budget.
export async function withRetries<T>(
  work: GeminiWork,
  count: number,
  limits: WorkLimits,
  call: (ai: GoogleGenAI) => Promise<T>,
): Promise<T> {
  const { GEMINI_API_KEY } = process.env;
  if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY must be set");
  client ??= new GoogleGenAI({ apiKey: GEMINI_API_KEY, httpOptions: { fetch: busyAwareFetch } });

  const background = !isOnDemand();
  if (background) checkBackgroundBudget(work, count, limits.backgroundPerDay);
  for (let attempt = 1; ; attempt++) {
    if (quotaResetsAt[work] > Date.now()) throw new GeminiDailyQuotaError(work, quotaResetsAt[work]);
    try {
      await waitForRoom(work, count, usableLimit(limits.perMinute, !background));
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => call(client!));
    } catch (err) {
      if (!(err instanceof GeminiBusyError)) throw err;
      if (limits.fillWindowOnBusy) sent[work].push({ at: Date.now(), count: limits.perMinute });
      if (err.daily) throw useUpDailyQuota(work);
      if (attempt === MAX_ATTEMPTS) throw err;
      await sleep(retryDelayMs(attempt, err.retryAfterMs));
    }
  }
}

// Counts count against background work's daily budget, or throws GeminiDailyQuotaError once it's used (logged once).
// Counted before the request, so concurrent requests can't all slip under the budget.
function checkBackgroundBudget(work: GeminiWork, count: number, budget: number): void {
  const used = backgroundUsed[work];
  const now = Date.now();
  if (used.resetsAt <= now) {
    used.resetsAt = nextQuotaReset(now);
    used.count = 0;
  }
  if (used.count + count <= budget) {
    used.count += count;
    return;
  }
  if (used.count < budget) {
    console.warn(
      `Background ${work} has used its budget of ${budget} for the day: skipping it until ${new Date(used.resetsAt).toISOString()}`,
    );
    used.count = budget;
  }
  throw new GeminiDailyQuotaError(work, used.resetsAt);
}

function useUpDailyQuota(work: GeminiWork): GeminiDailyQuotaError {
  const now = Date.now();
  if (quotaResetsAt[work] <= now) {
    quotaResetsAt[work] = nextQuotaReset(now);
    console.warn(
      `Gemini's daily ${work} quota is used up: skipping ${work} until ${new Date(quotaResetsAt[work]).toISOString()}`,
    );
  }
  return new GeminiDailyQuotaError(work, quotaResetsAt[work]);
}

// Whether a 429 body names a per-day quota (rather than a per-minute one) in its quotaId.
export function isDailyQuota(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const details = (parsed as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return false;
  return details.some(
    (detail: { violations?: unknown }) =>
      Array.isArray(detail?.violations) &&
      detail.violations.some(
        (violation: { quotaId?: unknown }) =>
          typeof violation?.quotaId === "string" && violation.quotaId.includes("PerDay"),
      ),
  );
}

// The next midnight in Pacific time after now.
export function nextQuotaReset(now: number): number {
  const today = pacificParts(now);
  // Midnight Pacific is 08:00 UTC in standard time and 07:00 in daylight time; the day after a change is either.
  for (const utcHour of [7, 8]) {
    const midnight = Date.UTC(today.year!, today.month! - 1, today.day! + 1, utcHour);
    if (pacificParts(midnight).hour === 0) return midnight;
  }
  throw new Error(`No Pacific midnight found after ${new Date(now).toISOString()}`);
}

function pacificParts(time: number): Partial<Record<Intl.DateTimeFormatPartTypes, number>> {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: QUOTA_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
    })
      .formatToParts(new Date(time))
      .map((part) => [part.type, Number(part.value)]),
  );
}

// How much of a per-minute limit a caller may use: all of it on demand, the rest of it in the background.
export function usableLimit(limit: number, onDemand: boolean): number {
  return onDemand ? limit : Math.max(1, limit - Math.ceil(limit * ON_DEMAND_SHARE));
}

// Whether count more fits in the window. An empty window always has room, so a request bigger than the limit still goes.
export function hasRoom(window: { at: number; count: number }[], now: number, count: number, limit: number): boolean {
  const used = window
    .filter((entry) => entry.at > now - RATE_WINDOW_MS)
    .reduce((sum, entry) => sum + entry.count, 0);
  return used === 0 || used + count <= limit;
}

async function waitForRoom(work: GeminiWork, count: number, limit: number): Promise<void> {
  const window = sent[work];
  for (;;) {
    const now = Date.now();
    while (window.length > 0 && window[0]!.at <= now - RATE_WINDOW_MS) window.shift();
    if (hasRoom(window, now, count, limit)) {
      window.push({ at: now, count });
      return;
    }
    await sleep(window[0]!.at + RATE_WINDOW_MS - now + 100);
  }
}

export function retryDelayMs(attempt: number, retryAfterMs: number | null): number {
  const backoff = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
  return Math.min(Math.max(backoff, retryAfterMs ?? 0), MAX_DELAY_MS);
}

// Retry-After in seconds or as a date, else Gemini's "retryDelay": "23s" from the error body.
export function retryAfterMs(header: string | null, body: string, now = Date.now()): number | null {
  const fromHeader = retryAfterHeaderMs(header, now);
  if (fromHeader !== null) return fromHeader;
  const [, delay] = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? [];
  return delay ? Number(delay) * 1000 : null;
}

// Every Gemini request goes through this: it times out a request Gemini never answers, and turns a 429 or 503 into a
// GeminiBusyError for withRetries.
const busyAwareFetch: typeof fetch = async (input, init) => {
  const timeout = AbortSignal.timeout(readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const res = await fetch(input, { ...init, signal });
  if (!RETRYABLE_STATUSES.has(res.status)) return res;
  const body = await res.text();
  throw new GeminiBusyError(res.status, retryAfterMs(res.headers.get("retry-after"), body), body);
};
