import { GoogleGenAI } from "@google/genai";
import { settings } from "../../../shared/env.js";
import { GeminiBusyError } from "./errors.js";

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({
    apiKey: settings.geminiApiKey,
    httpOptions: {
      // Every Gemini request goes through this: it turns a 429 or 503 into a GeminiBusyError for the caller to retry.
      // globalThis.fetch is looked up on each request, so a test that swaps it after the client exists still gets its stand-in.
      fetch: async (input, init) => {
        // The SDK has no timeout, so a request Gemini never answers would hold its slot forever.
        const timeout = AbortSignal.timeout(settings.geminiRequestTimeoutMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        const res = await globalThis.fetch(input, { ...init, signal });
        if (res.status !== 429 && res.status !== 503) return res;
        throw new GeminiBusyError(res.status, res.headers.get("retry-after"), await res.text());
      },
    },
  });
  return client;
}
