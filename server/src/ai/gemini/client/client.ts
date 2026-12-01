import { GoogleGenAI } from "@google/genai";
import { geminiSettings, numberSettings } from "../../../shared/env.js";
import { GeminiBusyError } from "./errors.js";

const RETRYABLE_STATUSES = new Set([429, 503]);

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({
    apiKey: geminiSettings().apiKey,
    httpOptions: { fetch: busyAwareFetch },
  });
  return client;
}

// Every Gemini request goes through this: it times out a request Gemini never answers, and turns a 429 or 503 into a
// GeminiBusyError for withRetries.
const busyAwareFetch: typeof fetch = async (input, init) => {
  // The SDK has no timeout, so a request Gemini never answers would hold its slot forever.
  const timeout = AbortSignal.timeout(numberSettings.geminiRequestTimeoutMs());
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
