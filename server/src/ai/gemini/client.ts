import { setTimeout as sleep } from "node:timers/promises";
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { readPositiveInt } from "../../shared/env.js";
import { retryAfterHeaderMs } from "../../shared/retryAfter.js";
import { isOnDemand, withGeminiSlot } from "./priority.js";

// Includes shared gemini functions to generate stuff etc.

// Retries: what happens when Gemini is busy or doesn't answer
const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // exponential backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;
const RETRYABLE_STATUSES = new Set([429, 503]);
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000; // the SDK has no timeout, so a request Gemini never answers would hold its slot forever

// Embedding model
const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2";
const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
export const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts

// Per-minute rate limits (free tier), for both embeddings and generation
const DEFAULT_EMBED_TEXTS_PER_MINUTE = 100; // each text counts as a request
const DEFAULT_GENERATE_REQUESTS_PER_MINUTE = 15; // Flash-Lite models
const RATE_WINDOW_MS = 60_000;
const ON_DEMAND_SHARE = 0.2; // of each per-minute limit, kept for requests a user is waiting on

// Daily quota (free tier)
const DEFAULT_BACKGROUND_EMBED_TEXTS_PER_DAY = 800; // of the 1,000 embedded texts a day, the rest is kept for user requests
const QUOTA_TIME_ZONE = "America/Los_Angeles"; // Both embedding and gen

let client: GoogleGenAI | undefined;

// Gemini is overloaded (503) or we're over quota (429).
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

// Generation and embeddings have separate quotas, so running out of one leaves the other working.
type GeminiWork = "generation" | "embedding";

// The day's quota for this kind of work is used up. Thrown without calling Gemini until the quota resets.
export class GeminiDailyQuotaError extends Error {
  constructor(
    readonly work: GeminiWork,
    readonly resetsAt: number,
  ) {
    super(
      `Gemini's daily ${work} quota is used up until ${new Date(resetsAt).toISOString()}`,
    );
  }
}

export function isDailyQuotaError(err: unknown): err is GeminiDailyQuotaError {
  return err instanceof GeminiDailyQuotaError;
}

const quotaResetsAt: Record<GeminiWork, number> = {
  generation: 0,
  embedding: 0,
};

// A 429's body names the quota that was hit in details[].violations[].quotaId: "GenerateRequestsPerDayPerProjectPerModel"
// for a daily one, "...PerMinute..." for the per-minute ones that backing off clears.
export function isDailyQuota(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const details = (parsed as { error?: { details?: unknown } } | null)?.error
    ?.details;
  if (!Array.isArray(details)) return false;
  return details.some(
    (detail: { violations?: unknown }) =>
      Array.isArray(detail?.violations) &&
      detail.violations.some(
        (violation: { quotaId?: unknown }) =>
          typeof violation?.quotaId === "string" &&
          violation.quotaId.includes("PerDay"),
      ),
  );
}

// The next midnight in Pacific time after now.
export function nextQuotaReset(now: number): number {
  const today = pacificParts(now);
  // Midnight Pacific is 08:00 UTC in standard time and 07:00 in daylight time; the day after a change is either.
  for (const utcHour of [7, 8]) {
    const midnight = Date.UTC(
      today.year!,
      today.month! - 1,
      today.day! + 1,
      utcHour,
    );
    if (pacificParts(midnight).hour === 0) return midnight;
  }
  throw new Error(
    `No Pacific midnight found after ${new Date(now).toISOString()}`,
  );
}

function pacificParts(
  time: number,
): Partial<Record<Intl.DateTimeFormatPartTypes, number>> {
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

// Texts embedded in the background since the quota last reset, in this process.
const backgroundEmbedded = { resetsAt: 0, count: 0 };

// Throws GeminiDailyQuotaError, as the real quota does, once background work has used its share of the day.
function checkBackgroundBudget(count: number): void {
  const now = Date.now();
  if (backgroundEmbedded.resetsAt <= now) {
    backgroundEmbedded.resetsAt = nextQuotaReset(now);
    backgroundEmbedded.count = 0;
  }
  const budget =
    readPositiveInt("GEMINI_EMBED_BACKGROUND_TEXTS_PER_DAY") ??
    DEFAULT_BACKGROUND_EMBED_TEXTS_PER_DAY;
  if (backgroundEmbedded.count + count <= budget) return;
  if (backgroundEmbedded.count < budget) {
    console.warn(
      `Background embedding has used its ${budget} texts for the day: skipping it until ${new Date(backgroundEmbedded.resetsAt).toISOString()}`,
    );
    backgroundEmbedded.count = budget; // logged once
  }
  throw new GeminiDailyQuotaError("embedding", backgroundEmbedded.resetsAt);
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

// facilitates every gemini req: a 429 or 503 is retried with exponential backoff
export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
): Promise<GenerateContentResponse> {
  const { GEMINI_MODEL } = process.env;
  if (!GEMINI_MODEL)
    throw new Error("GEMINI_API_KEY and GEMINI_MODEL must be set");
  return withRetries(
    "generation",
    (ai) => ai.models.generateContent({ ...params, model: GEMINI_MODEL }),
    // A generation 429 says how long to wait (retryDelay), which the retry honours.
    { pace: () => waitForRoom("generation", 1) },
  );
}

// One embedding per text, in order. texts are already prefixed for their task (see embeddings.ts).
export async function embedContent(texts: string[]): Promise<number[][]> {
  if (texts.length > MAX_EMBED_TEXTS)
    throw new Error(`At most ${MAX_EMBED_TEXTS} texts per embedding request`);
  const background = !isOnDemand();
  if (background) checkBackgroundBudget(texts.length);
  const model = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  // Each text is its own Content: gemini-embedding-2 merges the parts of one Content into a single embedding.
  const response = await withRetries(
    "embedding",
    (ai) =>
      ai.models.embedContent({
        model,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    {
      pace: () => waitForRoom("embedding", texts.length),
      onBusy: fillEmbeddingWindow,
    },
  );
  if (background) backgroundEmbedded.count += texts.length;
  const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
  if (
    vectors.length !== texts.length ||
    vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)
  ) {
    throw new Error(
      `Gemini returned ${vectors.length} embeddings for ${texts.length} texts`,
    );
  }
  return vectors;
}

// What was sent in the last minute for each kind of work, oldest first: requests for generation, texts for embeddings.
// Calls wait for room under the per-minute limit instead of being rejected, because retrying rejected requests kept the
// limit full. Background work leaves ON_DEMAND_SHARE of the limit free, so a user's request never waits behind it.
const sent: Record<GeminiWork, { at: number; count: number }[]> = {
  generation: [],
  embedding: [],
};

function perMinuteLimit(work: GeminiWork): number {
  return work === "embedding"
    ? (readPositiveInt("GEMINI_EMBED_TEXTS_PER_MINUTE") ??
        DEFAULT_EMBED_TEXTS_PER_MINUTE)
    : (readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ??
        DEFAULT_GENERATE_REQUESTS_PER_MINUTE);
}

// How much of a per-minute limit a caller may use: all of it on demand, the rest of it in the background.
export function usableLimit(limit: number, onDemand: boolean): number {
  return onDemand
    ? limit
    : Math.max(1, limit - Math.ceil(limit * ON_DEMAND_SHARE));
}

// Texts per embedding request: background batches stay within the background share of the per-minute limit, so they
// never take the part kept for users.
export function embedBatchSize(): number {
  return isOnDemand()
    ? MAX_EMBED_TEXTS
    : Math.min(
        MAX_EMBED_TEXTS,
        usableLimit(perMinuteLimit("embedding"), false),
      );
}

// Whether count more fits in the window. An empty window always has room, so a request bigger than the limit still goes.
export function hasRoom(
  window: { at: number; count: number }[],
  now: number,
  count: number,
  limit: number,
): boolean {
  const used = window
    .filter((entry) => entry.at > now - RATE_WINDOW_MS)
    .reduce((sum, entry) => sum + entry.count, 0);
  return used === 0 || used + count <= limit;
}

async function waitForRoom(work: GeminiWork, count: number): Promise<void> {
  const window = sent[work];
  const limit = usableLimit(perMinuteLimit(work), isOnDemand());
  for (;;) {
    const now = Date.now();
    while (window.length > 0 && window[0]!.at <= now - RATE_WINDOW_MS)
      window.shift();
    if (hasRoom(window, now, count, limit)) {
      window.push({ at: now, count });
      return;
    }
    await sleep(window[0]!.at + RATE_WINDOW_MS - now + 100);
  }
}

// Rejected requests seem to count against the limit too, so after one the whole window is left to clear.
function fillEmbeddingWindow(): void {
  sent.embedding.push({ at: Date.now(), count: perMinuteLimit("embedding") });
}

// A per-minute 429 or a 503 is retried with backoff. A daily 429 isn't: it throws GeminiDailyQuotaError, and so does
// every later call for the same work until the quota resets, without calling Gemini.
async function withRetries<T>(
  work: GeminiWork,
  call: (ai: GoogleGenAI) => Promise<T>,
  hooks: { pace?: () => Promise<void>; onBusy?: () => void } = {},
): Promise<T> {
  const { GEMINI_API_KEY } = process.env;
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY and GEMINI_MODEL must be set");
  }
  client ??= new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    httpOptions: { fetch: busyAwareFetch },
  });

  for (let attempt = 1; ; attempt++) {
    if (quotaResetsAt[work] > Date.now())
      throw new GeminiDailyQuotaError(work, quotaResetsAt[work]);
    try {
      await hooks.pace?.();
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => call(client!));
    } catch (err) {
      if (err instanceof GeminiBusyError) hooks.onBusy?.();
      if (err instanceof GeminiBusyError && err.daily)
        throw useUpDailyQuota(work);
      if (!(err instanceof GeminiBusyError) || attempt === MAX_ATTEMPTS)
        throw err;
      await sleep(retryDelayMs(attempt, err.retryAfterMs));
    }
  }
}

export function retryDelayMs(
  attempt: number,
  retryAfterMs: number | null,
): number {
  const backoff =
    BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
  return Math.min(Math.max(backoff, retryAfterMs ?? 0), MAX_DELAY_MS);
}

// Retry-After in seconds or as a date, else Gemini's "retryDelay": "23s" from the error body.
export function retryAfterMs(
  header: string | null,
  body: string,
  now = Date.now(),
): number | null {
  const fromHeader = retryAfterHeaderMs(header, now);
  if (fromHeader !== null) return fromHeader;
  const [, delay] = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? [];
  return delay ? Number(delay) * 1000 : null;
}

const busyAwareFetch: typeof fetch = async (input, init) => {
  const timeoutMs =
    readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? DEFAULT_REQUEST_TIMEOUT_MS;
  // Also covers reading the body, which the SDK does after this returns.
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  const res = await fetch(input, { ...init, signal });
  if (!RETRYABLE_STATUSES.has(res.status)) return res;
  const body = await res.text();
  throw new GeminiBusyError(
    res.status,
    retryAfterMs(res.headers.get("retry-after"), body),
    body,
  );
};
