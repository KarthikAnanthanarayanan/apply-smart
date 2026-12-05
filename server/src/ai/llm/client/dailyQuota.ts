import { GeminiDailyQuotaError, type GeminiWork } from "./errors.js";

const QUOTA_TIME_ZONE = "America/Los_Angeles"; // daily quotas reset at midnight Pacific time

// When Google's daily quota resets, once a daily 429 has said it's used up: per kind of work, and for generation per
// model (each model has its own daily quota).
const quotaResetsAt = new Map<string, number>();

const quotaKey = (work: GeminiWork, model?: string) => (model ? `${work}:${model}` : work);

// Throws GeminiDailyQuotaError while Google's daily quota for this work (and model) is used up.
export function checkDailyQuota(work: GeminiWork, model?: string): void {
  const resetsAt = dailyLimitResetsAt(work, model);
  if (resetsAt !== null) throw new GeminiDailyQuotaError(work, resetsAt);
}

// When this work (on this model) would be refused without calling Gemini, until the time it's allowed again: Google's
// daily quota is used up. Null while a request may go.
export function dailyLimitResetsAt(work: GeminiWork, model?: string): number | null {
  const resetsAt = quotaResetsAt.get(quotaKey(work, model)) ?? 0;
  return resetsAt > Date.now() ? resetsAt : null;
}

// Records a daily 429: this work (on this model) is skipped until the quota resets (logged once).
export function useUpDailyQuota(work: GeminiWork, model?: string): GeminiDailyQuotaError {
  const now = Date.now();
  const key = quotaKey(work, model);
  if ((quotaResetsAt.get(key) ?? 0) <= now) {
    quotaResetsAt.set(key, nextQuotaReset(now));
    console.warn(
      `Gemini's daily ${model ? `${model} ` : ""}${work} quota is used up: skipping it until ${new Date(quotaResetsAt.get(key)!).toISOString()}`,
    );
  }
  return new GeminiDailyQuotaError(work, quotaResetsAt.get(key)!);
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
