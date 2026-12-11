import { setTimeout as sleep } from "node:timers/promises";
import type { GoogleGenAI } from "@google/genai";
import { retryAfterHeaderMs } from "../../../shared/retryAfter.js";
import { geminiClient } from "./client.js";
import { checkDailyQuota, useUpDailyQuota } from "./dailyQuota.js";
import { GeminiBusyError } from "./errors.js";
import { isOnDemand, withGeminiSlot } from "./gate.js";
import { fillWindow, usableLimit, waitForRoom } from "./pacing.js";

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // expo backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;

// An embedding request of count texts: paced under perMinute (Google's per-minute limit, of which background work leaves
// a share for users: pacing.ts), then sent holding a slot (gate.ts), and retried with backoff while Gemini is busy.
export async function withRetries<T>(count: number, perMinute: number, call: (ai: GoogleGenAI) => Promise<T>): Promise<T> {
  const ai = geminiClient();
  const onDemand = isOnDemand();
  for (let attempt = 1; ; attempt++) {
    checkDailyQuota("embedding");
    try {
      await waitForRoom(count, usableLimit(perMinute, onDemand));
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => call(ai));
    } catch (err) {
      if (!(err instanceof GeminiBusyError)) throw err;
      fillWindow(perMinute); // a rejected request counts against the per-minute limit too, so leave the window to clear
      if (err.daily) throw useUpDailyQuota("embedding");
      if (attempt === MAX_ATTEMPTS) throw err;
      await sleep(retryDelayMs(attempt, retryAfterMs(err.retryAfter, err.body)));
    }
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
