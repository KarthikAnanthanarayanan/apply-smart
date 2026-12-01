import { GeminiDailyQuotaError, type GeminiWork } from "./errors.js";

const QUOTA_TIME_ZONE = "America/Los_Angeles"; // daily quotas reset at midnight Pacific time

// When Google's daily quota resets, once a daily 429 has said it's used up
const quotaResetsAt: Record<GeminiWork, number> = {
  generation: 0,
  embedding: 0,
};
// What background work has used of its daily budget, and when that count starts again
const backgroundUsed: Record<GeminiWork, { resetsAt: number; count: number }> =
  {
    generation: { resetsAt: 0, count: 0 },
    embedding: { resetsAt: 0, count: 0 },
  };

// Throws GeminiDailyQuotaError while Google's daily quota for this work is used up.
export function checkDailyQuota(work: GeminiWork): void {
  if (quotaResetsAt[work] > Date.now())
    throw new GeminiDailyQuotaError(work, quotaResetsAt[work]);
}

// Counts count against background work's daily budget, or throws GeminiDailyQuotaError once it's used (logged once).
export function checkBackgroundBudget(
  work: GeminiWork,
  count: number,
  budget: number,
): void {
  const used = backgroundUsed[work];
  const now = Date.now();
  if (used.resetsAt <= now) {
    used.resetsAt = nextQuotaReset(now);
    used.count = 0;
  }
  if (used.count + count <= budget) {
    used.count += count;
    return;
  }
  if (used.count < budget) {
    console.warn(
      `Background ${work} has used its budget of ${budget} for the day: skipping it until ${new Date(used.resetsAt).toISOString()}`,
    );
    used.count = budget;
  }
  throw new GeminiDailyQuotaError(work, used.resetsAt);
}

// When this work would be refused without calling Gemini, until the time it's allowed again: Google's daily quota is
// used up, or (given background work's budget) that budget is. Null while a request may go.
export function dailyLimitResetsAt(
  work: GeminiWork,
  backgroundBudget: number | null,
): number | null {
  const now = Date.now();
  if (quotaResetsAt[work] > now) return quotaResetsAt[work];
  const used = backgroundUsed[work];
  if (backgroundBudget !== null && used.resetsAt > now && used.count >= backgroundBudget)
    return used.resetsAt;
  return null;
}

// What background work has used of its daily budget since the quota last reset.
export function backgroundUsedToday(work: GeminiWork): number {
  const used = backgroundUsed[work];
  return used.resetsAt > Date.now() ? used.count : 0;
}

// Records a daily 429: this work is skipped until the quota resets (logged once).
export function useUpDailyQuota(work: GeminiWork): GeminiDailyQuotaError {
  const now = Date.now();
  if (quotaResetsAt[work] <= now) {
    quotaResetsAt[work] = nextQuotaReset(now);
    console.warn(
      `Gemini's daily ${work} quota is used up: skipping ${work} until ${new Date(quotaResetsAt[work]).toISOString()}`,
    );
  }
  return new GeminiDailyQuotaError(work, quotaResetsAt[work]);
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
