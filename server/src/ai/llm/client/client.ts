import { GoogleGenAI } from "@google/genai";
import { geminiSettings, numberSettings } from "../../../shared/env.js";
import { GeminiBusyError } from "./errors.js";
import { mockFetch } from "./fakeGemini.js";
import { cappedFetch, recordingFetch, replayFetch } from "./fixtures.js";
import { fixtureDir, geminiMode, type GeminiMode } from "./mode.js";

const RETRYABLE_STATUSES = new Set([429, 503]);

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({
    apiKey: geminiSettings().apiKey,
    httpOptions: { fetch: busyAwareFetch(transportFor(geminiMode())) },
  });
  return client;
}

// What answers a request in each GEMINI_MODE (mode.ts). Only live and record reach Google.
export function transportFor(mode: GeminiMode): typeof fetch {
  switch (mode) {
    case "live":
      return cappedFetch(globalFetch);
    case "record":
      return recordingFetch(cappedFetch(globalFetch), fixtureDir());
    case "replay":
      return replayFetch(fixtureDir());
    case "mock":
      return mockFetch;
  }
}

// Looked up on each request, so a test that swaps globalThis.fetch after the client exists still gets its stand-in.
const globalFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

// Every Gemini request goes through this: it times out a request Gemini never answers, and turns a 429 or 503 into a GeminiBusyError for withRetries.
export const busyAwareFetch =
  (transport: typeof fetch): typeof fetch =>
  async (input, init) => {
    // The SDK has no timeout, so a request Gemini never answers would hold its slot forever.
    const timeout = AbortSignal.timeout(numberSettings.geminiRequestTimeoutMs());
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const res = await transport(input, { ...init, signal });
    if (!RETRYABLE_STATUSES.has(res.status)) return res;
    throw new GeminiBusyError(res.status, res.headers.get("retry-after"), await res.text());
  };
