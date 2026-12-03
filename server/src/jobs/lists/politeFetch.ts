import { setTimeout as sleep } from "node:timers/promises";
import { retryAfterHeaderMs } from "../../shared/retryAfter.js";
import { errorMessage } from "../../shared/errors.js";

// Every request the list resolver sends to a site that isn't ours: Common Crawl's index, employers' sites and job
// boards. It obeys each host's robots.txt (RFC 9309), sends at most MAX_PER_HOST requests to a host at once, times out,
// and backs off and retries a 429 or 5xx. It sends the HTTP client's own User-Agent and claims to be nothing else.

export const MAX_PER_HOST = 2;
const TIMEOUT_MS = 20_000;
const RETRIES = 3;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_WAIT_MS = 60_000;
const MAX_BODY_BYTES = 5_000_000; // a page bigger than this isn't a job ad

export type PoliteResult =
  | { ok: true; status: number; url: string; text: string; contentType: string }
  | { ok: false; status?: number; reason: string; transient: boolean };

export interface PoliteOptions {
  timeoutMs?: number;
  retries?: number;
  accept?: string;
}

// ---- robots.txt ----

interface Rule {
  allow: boolean;
  pattern: string;
}
// Per origin: the rules for any user agent ("*"), or "all" / "none" when the file says nothing or can't be read.
type Robots = Rule[] | "all" | "none";
interface RobotsFile {
  rules: Robots;
  status: number | null; // the robots.txt request's status, null when it got no answer
  text: string;
  at: number;
}
const ROBOTS_TTL_MS = 12 * 60 * 60_000;
const robotsCache = new Map<string, Promise<RobotsFile>>();

export function clearRobotsCache(): void {
  robotsCache.clear();
}

// Reads the "User-agent: *" group's Allow and Disallow lines. We send no product token of our own, so only "*" applies.
export function parseRobots(text: string): Rule[] {
  const rules: Rule[] = [];
  let agents: string[] = [];
  let inRules = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
    } else if (field === "allow" || field === "disallow") {
      inRules = true;
      if (agents.includes("*") && value) rules.push({ allow: field === "allow", pattern: value });
    }
  }
  return rules;
}

// RFC 9309: the longest matching rule wins, Allow on a tie; "*" matches any run of characters and "$" ends the path.
export function robotsAllow(rules: Robots, pathAndQuery: string): boolean {
  if (rules === "all") return true;
  if (rules === "none") return false;
  let best: Rule | null = null;
  for (const rule of rules) {
    const regex = new RegExp(
      `^${rule.pattern
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")
        .replace(/\\\$$/, "$")}`,
    );
    if (!regex.test(pathAndQuery)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

// An origin's robots.txt, fetched once per ROBOTS_TTL_MS.
export async function robotsFile(origin: string): Promise<RobotsFile> {
  const cached = robotsCache.get(origin);
  if (cached && Date.now() - (await cached).at < ROBOTS_TTL_MS) return cached;
  const file = (async (): Promise<RobotsFile> => {
    const res = await limited(new URL(origin).host, () => send(`${origin}/robots.txt`, { timeoutMs: 10_000 }));
    const at = Date.now();
    if (res.ok) return { rules: parseRobots(res.text), status: res.status, text: res.text, at };
    // RFC 9309: a 4xx means there are no rules; a 5xx or no answer means assume everything is disallowed.
    const status = res.status ?? null;
    return { rules: status !== null && status >= 400 && status < 500 ? "all" : "none", status, text: "", at };
  })();
  robotsCache.set(origin, file);
  return file;
}

export async function allowedByRobots(url: string): Promise<boolean> {
  const parsed = new URL(url);
  return robotsAllow((await robotsFile(parsed.origin)).rules, parsed.pathname + parsed.search);
}

// ---- per-host limit ----

const active = new Map<string, number>();
const waiting = new Map<string, (() => void)[]>();

async function limited<T>(host: string, fn: () => Promise<T>): Promise<T> {
  while ((active.get(host) ?? 0) >= MAX_PER_HOST) {
    await new Promise<void>((resolve) => waiting.set(host, [...(waiting.get(host) ?? []), resolve]));
  }
  active.set(host, (active.get(host) ?? 0) + 1);
  try {
    return await fn();
  } finally {
    active.set(host, active.get(host)! - 1);
    const next = waiting.get(host)?.shift();
    if (next) next();
  }
}

// ---- requests ----

// A GET that robots.txt allows, retried on 429 and 5xx. Redirects are followed, each hop checked against its own
// host's robots.txt.
export async function politeGet(url: string, options: PoliteOptions = {}): Promise<PoliteResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: `not a URL: ${url}`, transient: false };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, reason: "not a web link", transient: false };
  if (!(await allowedByRobots(parsed.href)))
    return { ok: false, reason: `robots.txt disallows ${parsed.host}${parsed.pathname}`, transient: false };
  const retries = options.retries ?? RETRIES;
  for (let attempt = 0; ; attempt++) {
    const res = await limited(parsed.host, () => send(parsed.href, options));
    if (res.ok || !res.transient || res.status === undefined || attempt >= retries) return res;
    await sleep(Math.min(Math.max(FIRST_RETRY_MS * 2 ** attempt, (res as { retryAfterMs?: number }).retryAfterMs ?? 0), MAX_RETRY_WAIT_MS));
  }
}

async function send(url: string, options: PoliteOptions, hops = 0): Promise<PoliteResult & { retryAfterMs?: number }> {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: options.accept ? { Accept: options.accept } : {},
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return {
      ok: false,
      reason: timedOut ? `timed out after ${timeoutMs / 1000}s` : `network error: ${errorMessage(err)}`,
      transient: true,
    };
  }
  if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
    await res.body?.cancel();
    if (hops >= 5) return { ok: false, status: res.status, reason: "too many redirects", transient: false };
    const next = new URL(res.headers.get("location")!, url).href;
    if (!(await allowedByRobots(next)))
      return { ok: false, status: res.status, reason: `robots.txt disallows the redirect to ${next}`, transient: false };
    return send(next, options, hops + 1);
  }
  if (!res.ok) {
    await res.body?.cancel();
    const transient = res.status === 429 || res.status >= 500;
    return {
      ok: false,
      status: res.status,
      reason: `HTTP ${res.status}`,
      transient,
      retryAfterMs: retryAfterHeaderMs(res.headers.get("retry-after")) ?? undefined,
    };
  }
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    await res.body?.cancel();
    return { ok: false, status: res.status, reason: `response too large (${declared} bytes)`, transient: false };
  }
  try {
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) return { ok: false, status: res.status, reason: "response too large", transient: false };
    return { ok: true, status: res.status, url, text: text.replaceAll("\0", ""), contentType: res.headers.get("content-type") ?? "" };
  } catch (err) {
    return { ok: false, reason: `reading the response failed: ${errorMessage(err)}`, transient: true };
  }
}
