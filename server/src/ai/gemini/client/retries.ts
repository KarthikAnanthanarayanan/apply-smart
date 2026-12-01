import { setTimeout as sleep } from "node:timers/promises";
import type { GoogleGenAI } from "@google/genai";
import { retryAfterHeaderMs } from "../../../shared/retryAfter.js";
import { geminiClient } from "./client.js";
import {
  checkBackgroundBudget,
  checkDailyQuota,
  useUpDailyQuota,
} from "./dailyQuota.js";
import { GeminiBusyError, type GeminiWork } from "./errors.js";
import { isOnDemand, withGeminiSlot } from "./gate.js";
import { fillWindow, usableLimit, waitForRoom } from "./pacing.js";

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 2_000; // exponential backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;

// A kind of work's limits, counted in its own unit: texts for embeddings, requests for generation.
export interface WorkLimits {
  perMinute: number; // Google's per-minute limit; background work leaves a share of it for users
  backgroundPerDay: number; // what background work may use a day, leaving the rest of Google's daily limit for users
  fillWindowOnBusy?: boolean; // a rejected request counts against the per-minute limit too, so leave the window to clear
}

// Sends count (requests or texts) of work within its limits. A per-minute 429 or a 503 is retried with backoff,
// honouring the wait Gemini asks for. A daily 429 isn't retried: it throws GeminiDailyQuotaError, and so does every
// later call for the same work until the quota resets, without calling Gemini. So does background work past its budget.
export async function withRetries<T>(
  work: GeminiWork,
  count: number,
  limits: WorkLimits,
  call: (ai: GoogleGenAI) => Promise<T>,
): Promise<T> {
  const ai = geminiClient();
  const onDemand = isOnDemand();
  if (!onDemand) checkBackgroundBudget(work, count, limits.backgroundPerDay);
  for (let attempt = 1; ; attempt++) {
    checkDailyQuota(work);
    try {
      await waitForRoom(work, count, usableLimit(limits.perMinute, onDemand));
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      return await withGeminiSlot(() => call(ai));
    } catch (err) {
      if (!(err instanceof GeminiBusyError)) throw err;
      if (limits.fillWindowOnBusy) fillWindow(work, limits.perMinute);
      if (err.daily) throw useUpDailyQuota(work);
      if (attempt === MAX_ATTEMPTS) throw err;
      await sleep(
        retryDelayMs(attempt, retryAfterMs(err.retryAfter, err.body)),
      );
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
