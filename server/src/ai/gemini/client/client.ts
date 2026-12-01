import { GoogleGenAI } from "@google/genai";
import { readPositiveInt } from "../../../shared/env.js";
import { GeminiBusyError } from "./errors.js";

const RETRYABLE_STATUSES = new Set([429, 503]);
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000; // the SDK has no timeout, so a request Gemini never answers would hold its slot forever

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  const { GEMINI_API_KEY } = process.env;
  if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY must be set");
  client ??= new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    httpOptions: { fetch: busyAwareFetch },
  });
  return client;
}

// Every Gemini request goes through this: it times out a request Gemini never answers, and turns a 429 or 503 into a
// GeminiBusyError for withRetries.
const busyAwareFetch: typeof fetch = async (input, init) => {
  const timeout = AbortSignal.timeout(
    readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? DEFAULT_REQUEST_TIMEOUT_MS,
  );
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  const res = await fetch(input, { ...init, signal });
  if (!RETRYABLE_STATUSES.has(res.status)) return res;
  throw new GeminiBusyError(
    res.status,
    res.headers.get("retry-after"),
    await res.text(),
  );
};
