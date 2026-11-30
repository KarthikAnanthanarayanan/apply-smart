import { setTimeout as sleep } from "node:timers/promises";
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { withGeminiSlot } from "./priority.js";

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;
const RETRYABLE_STATUSES = new Set([429, 503]);

let client: GoogleGenAI | undefined;

// Gemini is overloaded (503) or we're over quota (429). retryAfterMs is how long it asked us to wait, if it said.
class GeminiBusyError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
    body: string,
  ) {
    super(`Gemini returned HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

// Every Gemini request goes through here, in the priority order priority.ts sets: a 429 or 503 is retried with exponential backoff, waiting at least as
// long as the response's Retry-After (or the retryDelay Gemini puts in the error body).
export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
): Promise<GenerateContentResponse> {
  const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    throw new Error("GEMINI_API_KEY and GEMINI_MODEL must be set");
  }
  client ??= new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    httpOptions: { fetch: busyAwareFetch },
  });

  for (let attempt = 1; ; attempt++) {
    try {
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => client!.models.generateContent({ ...params, model: GEMINI_MODEL }));
    } catch (err) {
      if (!(err instanceof GeminiBusyError) || attempt === MAX_ATTEMPTS) throw err;
      await sleep(retryDelayMs(attempt, err.retryAfterMs));
    }
  }
}

export function retryDelayMs(attempt: number, retryAfterMs: number | null): number {
  const backoff = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
  return Math.min(Math.max(backoff, retryAfterMs ?? 0), MAX_DELAY_MS);
}

// Retry-After in seconds or as a date, else Gemini's "retryDelay": "23s" from the error body.
export function retryAfterMs(header: string | null, body: string, now = Date.now()): number | null {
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
  throw new GeminiBusyError(res.status, retryAfterMs(res.headers.get("retry-after"), body), body);
};
