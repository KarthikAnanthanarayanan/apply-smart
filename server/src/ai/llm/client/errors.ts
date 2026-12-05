// Generation and embeddings have separate quotas, so running out of one leaves the other working
export type GeminiWork = "generation" | "embedding";

// Gemini was overloaded (503) or we're over a quota (429)
export class GeminiBusyError extends Error {
  readonly daily: boolean; // a per-day quota, which no backoff within the run will clear
  constructor(
    readonly status: number,
    readonly retryAfter: string | null, // the Retry-After header
    readonly body: string,
  ) {
    super(`Gemini returned HTTP ${status}: ${body.slice(0, 300)}`);
    this.daily = status === 429 && isDailyQuota(body);
  }
}

// The day's quota for this kind of work is used up. Thrown without calling Gemini until the quota resets.
export class GeminiDailyQuotaError extends Error {
  constructor(
    readonly work: GeminiWork,
    readonly resetsAt: number,
  ) {
    super(`Gemini's daily ${work} quota is used up until ${new Date(resetsAt).toISOString()}`);
  }
}

// Every model refused a generation request (429): the primary after one quick retry, then the fallback.
export class GeminiRefusedError extends Error {
  constructor(
    readonly models: string[],
    readonly last: Error,
  ) {
    super(`Gemini refused the request on ${models.join(" and ")}: ${last.message}`);
  }
}

// Whether a 429 body names a per-day quota (rather than a per-minute one) in its quotaId.
export function isDailyQuota(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const details = (parsed as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return false;
  return details.some(
    (detail: { violations?: unknown }) =>
      Array.isArray(detail?.violations) &&
      detail.violations.some(
        (violation: { quotaId?: unknown }) => typeof violation?.quotaId === "string" && violation.quotaId.includes("PerDay"),
      ),
  );
}
