import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { retryAfterHeaderMs, retryWaitMs } from "../../../shared/retryAfter.js";
import { errorMessage } from "../../../shared/errors.js";
import { oneLine } from "../../../ai/prompts/promptText.js";
import { tidyTitle } from "../../ingest/tidyTitle.js";
import type { JobMetadata } from "../../metadata.js";
import { numberSettings } from "../../../shared/env.js";

const JOB_BOARDS = [
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "workable",
  "teamtailor",
  "bamboohr",
  "smartrecruiters",
  "rippling",
  "jobadder",
  "pageup",
  "oracle",
  "prosple",
] as const;
export type JobBoard = (typeof JOB_BOARDS)[number];

export interface AtsJob {
  boardJobId: string;
  title: string;
  city: string | null;
  state: string | null;
  country: string | null; // "Australia", or null when the job is outside Australia
  morePlaces?: number; // how many other places in Australia it's in (placeJob)
  metadata: JobMetadata; // work mode, job type and posting date, from jobMetadata
  applyUrl: string | null;
  raw: Record<string, unknown>;
  // When the board says the job was last updated, else when it was posted, else null (see jobDate).
  // Only ingestion fills a missing date.
  updatedAt: string | null;
  // The same job listed twice on one board (Greenhouse's internal_job_id, Workday's requisition id), when the board
  // says.
  sharedId?: string | null;
  // The employer, for a board that lists many (Prosple): saved as the job's company name instead of the board's;
  // null when the board names none.
  companyName?: string | null;
  // The board's own text for where the job is, which tells postings apart when no city could be read from it
  // ("Roden Cutler Lodge, Gordon" and "Elizabeth Lodge, Rushcutters Bay").
  locationText?: string | null;
}

export type FetchJobsResult =
  // companyName: the company's name ("Bellroy"), when one was found, and which kind of source gave it.
  | { ok: true; jobs: AtsJob[]; companyName?: string; companyNameSource?: NameKind }
  // skipped: the board wasn't read on purpose (Prosple without credentials): not a failure, and nothing is closed.
  | { ok: false; reason: string; status?: number; skipped?: true };

// What the nightly sync already knows about the company being fetched, so a fetcher sends no request it doesn't need:
// the ids of the jobs already stored, and whether its name is wanted (only a placeholder name is replaced). Discovery
// fetches with none of it.
export interface KnownBoard {
  jobIds: Set<string>;
  wantsName: boolean;
}
export const knownBoard = new AsyncLocalStorage<KnownBoard>();

// Where a company's name came from: a job's schema.org hiring organisation, the board's own company or account name,
// or the careers page's name or title.
export type NameKind = "hiring organisation" | "board" | "page";

// A job's description HTML from its detail page, for boards whose listing has none. null when the page has none.
export type FetchDescriptionResult = { ok: true; description: string | null } | { ok: false; reason: string; status?: number };

export const NOT_JSON = "response wasn't JSON";
const TIMED_OUT = "timed out";
const NETWORK_ERROR = "network error";

type Failure = { ok: false; reason: string; status?: number; retryAfterMs?: number | null };
type JsonResult = { ok: true; body: unknown } | Failure;

export function getJson(url: string, timeoutMs = numberSettings.boardRequestTimeoutMs()): Promise<JsonResult> {
  return request(url, { headers: { Accept: "application/json" } }, true, timeoutMs);
}

const RETRY_STATUSES = new Set([429, 503]);

// getJson, retrying a 429 or 503 after 2s, 4s, 8s... up to BOARD_REQUEST_RETRIES times.
export function getJsonRetrying(url: string, timeoutMs = numberSettings.boardRequestTimeoutMs()): Promise<JsonResult> {
  return retrying(() => getJson(url, timeoutMs));
}

export function postJson(url: string, body: unknown): Promise<JsonResult> {
  const headers = { Accept: "application/json", "Content-Type": "application/json" };
  return request(url, { method: "POST", headers, body: JSON.stringify(body) }, true);
}

// postJson, retrying like getJsonRetrying.
export function postJsonRetrying(url: string, body: unknown): Promise<JsonResult> {
  return retrying(() => postJson(url, body));
}

// A page's text, retrying a 429 or 503 like getJsonRetrying.
export function getTextRetrying(
  url: string,
  retries = numberSettings.boardRequestRetries(),
): Promise<{ ok: true; body: string } | Failure> {
  return retrying(() => request(url, {}, false), retries) as Promise<{ ok: true; body: string } | Failure>;
}

async function retrying(send: () => Promise<JsonResult>, retries = numberSettings.boardRequestRetries()): Promise<JsonResult> {
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    const wait = retryWaitMs(attempt, res.ok ? null : (res.retryAfterMs ?? null));
    if (res.ok || !RETRY_STATUSES.has(res.status ?? 0) || attempt >= retries || wait === null) return res;
    await sleep(wait);
  }
}

// One request, with every kind of failure returned as a reason instead of thrown. Its body is read as JSON when json is
// set, else as text.
async function request(
  url: string,
  init: RequestInit,
  json: boolean,
  timeoutMs = numberSettings.boardRequestTimeoutMs(),
): Promise<JsonResult> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") return { ok: false, reason: `${TIMED_OUT} after ${timeoutMs / 1000}s` };
    return { ok: false, reason: `${NETWORK_ERROR}: ${errorMessage(err)}` };
  }

  // An unread body holds its connection until it's garbage collected.
  if (!res.ok) await res.body?.cancel();
  if (res.status === 404) return { ok: false, reason: json ? "board not found (404)" : "not found (404)", status: 404 };
  if (!res.ok)
    return {
      ok: false,
      reason: `HTTP ${res.status} ${res.statusText}`,
      status: res.status,
      retryAfterMs: retryAfterHeaderMs(res.headers.get("retry-after")),
    };
  // "application/json", and Teamtailor's "application/feed+json".
  if (json && !/json/i.test(res.headers.get("content-type") ?? "")) {
    await res.body?.cancel();
    return { ok: false, reason: NOT_JSON };
  }

  try {
    const text = await res.text();
    return { ok: true, body: json ? JSON.parse(text, withoutNul) : text.replaceAll("\0", "") };
  } catch (err) {
    // The timeout covers reading the body too: a big board can run out of time mid-download.
    if (err instanceof Error && err.name === "TimeoutError")
      return { ok: false, reason: `${TIMED_OUT} after ${timeoutMs / 1000}s reading the response` };
    return { ok: false, reason: `${json ? "invalid JSON" : NETWORK_ERROR}: ${errorMessage(err)}` };
  }
}

// Postgres can't store a NUL character in text or jsonb, so a job with one in any field failed to save every night.
function withoutNul(_key: string, value: unknown): unknown {
  if (typeof value === "string") return value.includes("\0") ? value.replaceAll("\0", "") : value;
  if (isRecord(value) && Object.keys(value).some((key) => key.includes("\0")))
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key.replaceAll("\0", ""), v]));
  return value;
}

// A web link, or null. A board's apply link is shown to users as a link, so a javascript: or data: one is dropped.
export function webUrlOrNull(value: unknown): string | null {
  const text = stringOrNull(value)?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : null;
  } catch {
    return null;
  }
}

// A failure that may well not happen again later: a timeout, a network error, rate limiting or a server error.
export function isTransientFailure(failure: { reason: string; status?: number }): boolean {
  if (failure.status !== undefined) return failure.status === 429 || failure.status >= 500;
  return failure.reason.startsWith(TIMED_OUT) || failure.reason.startsWith(NETWORK_ERROR);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The records in a list, or a single record as a list: [{...}, "x"] -> [{...}], {...} -> [{...}].
export function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

// Every fetcher skips invalid records with this check and no other.
export function validJob(id: unknown, title: unknown, hidden = false): { id: string; title: string } | null {
  const validId = typeof id === "number" && Number.isFinite(id) ? String(id) : stringOrNull(id);
  // On one line, without the shouting and calls to action (tidyTitle.ts).
  const validTitle = tidyTitle(oneLine(stringOrNull(title) ?? ""));
  return validId && validTitle && !hidden ? { id: validId, title: validTitle } : null;
}

export function unexpectedShape(expected: string): { ok: false; reason: string } {
  return { ok: false, reason: `unexpected response shape: expected ${expected}` };
}

// The board's last-updated date, else its posting date(s) in the order given, else null.
export function jobDate(updated: unknown, ...posted: unknown[]): string | null {
  for (const value of [updated, ...posted]) {
    const date = isoDateOrNull(value);
    if (date) return date;
  }
  return null;
}

export function isoDateOrNull(value: unknown): string | null {
  if (typeof value !== "number" && stringOrNull(value) === null) return null;
  const date = new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
