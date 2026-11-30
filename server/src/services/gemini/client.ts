import { setTimeout as sleep } from "node:timers/promises";
import {
  GoogleGenAI,
  type BatchJob,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type InlinedRequest,
} from "@google/genai";
import { withGeminiSlot } from "./priority.js";

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // expo backoff doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;
const RETRYABLE_STATUSES = new Set([429, 503]);

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2";
export const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
export const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts
const DEFAULT_EMBED_TEXTS_PER_MINUTE = 100; // the free tier's limit; each text counts as a request
const EMBED_WINDOW_MS = 60_000;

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
    this.daily = /PerDay/i.test(body);
  }
}

export function isDailyQuotaError(err: unknown): boolean {
  return err instanceof GeminiBusyError && err.daily;
}

// facilitates every gemini req: a 429 or 503 is retried with exponential backoff
export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
): Promise<GenerateContentResponse> {
  const model = generationModel();
  return withRetries((ai) => ai.models.generateContent({ ...params, model }));
}

// One embedding per text, in order. texts are already prefixed for their task (see embeddings.ts).
export async function embedContent(texts: string[]): Promise<number[][]> {
  if (texts.length > MAX_EMBED_TEXTS)
    throw new Error(`At most ${MAX_EMBED_TEXTS} texts per embedding request`);
  const model = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  // Each text is its own Content: gemini-embedding-2 merges the parts of one Content into a single embedding.
  const response = await withRetries(
    (ai) =>
      ai.models.embedContent({
        model,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    {
      pace: () => waitForEmbedBudget(texts.length),
      // Rejected requests seem to count against the limit too, so after one the whole window is left to clear.
      onBusy: () => sentTexts.push({ at: Date.now(), count: embedTextsPerMinute() }),
    },
  );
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

// Batch API: half price, finished within 24 hours (usually much sooner). Requests share the model in GEMINI_MODEL.
export function createBatch(
  requests: InlinedRequest[],
  displayName: string,
): Promise<BatchJob> {
  const model = generationModel();
  return withRetries((ai) =>
    ai.batches.create({ model, src: requests, config: { displayName } }),
  );
}

export function getBatch(name: string): Promise<BatchJob> {
  return withRetries((ai) => ai.batches.get({ name }));
}

export function cancelBatch(name: string): Promise<void> {
  return withRetries((ai) => ai.batches.cancel({ name }));
}

function generationModel(): string {
  const { GEMINI_MODEL } = process.env;
  if (!GEMINI_MODEL) throw new Error("GEMINI_API_KEY and GEMINI_MODEL must be set");
  return GEMINI_MODEL;
}

// Texts sent for embedding in the last minute, oldest first. Embedding waits for room under the per-minute limit
// instead of being rejected, because retrying rejected requests kept the limit full.
const sentTexts: { at: number; count: number }[] = [];

function embedTextsPerMinute(): number {
  return (
    Number(process.env.GEMINI_EMBED_TEXTS_PER_MINUTE) ||
    DEFAULT_EMBED_TEXTS_PER_MINUTE
  );
}

async function waitForEmbedBudget(count: number): Promise<void> {
  const limit = embedTextsPerMinute();
  for (;;) {
    const now = Date.now();
    while (sentTexts.length > 0 && sentTexts[0]!.at <= now - EMBED_WINDOW_MS)
      sentTexts.shift();
    const used = sentTexts.reduce((sum, sent) => sum + sent.count, 0);
    if (used + count <= limit || sentTexts.length === 0) {
      sentTexts.push({ at: now, count });
      return;
    }
    await sleep(sentTexts[0]!.at + EMBED_WINDOW_MS - now + 100);
  }
}

async function withRetries<T>(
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
    try {
      await hooks.pace?.();
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => call(client!));
    } catch (err) {
      if (err instanceof GeminiBusyError) hooks.onBusy?.();
      if (
        !(err instanceof GeminiBusyError) ||
        err.daily ||
        attempt === MAX_ATTEMPTS
      )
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
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  const [, delay] = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? [];
  return delay ? Number(delay) * 1000 : null;
}

const busyAwareFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (!RETRYABLE_STATUSES.has(res.status)) return res;
  const body = await res.text();
  throw new GeminiBusyError(
    res.status,
    retryAfterMs(res.headers.get("retry-after"), body),
    body,
  );
};
