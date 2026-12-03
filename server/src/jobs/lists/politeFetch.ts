import { setTimeout as sleep } from "node:timers/promises";
import { retryAfterHeaderMs } from "../../shared/retryAfter.js";
import { errorMessage } from "../../shared/errors.js";

// Every request the list resolver sends to a site that isn't ours: the list's repo, employers' sites and job boards.
// It never goes to an address on a private network or to the list's own site, and it obeys each host's robots.txt (RFC 9309), sends at most MAX_PER_HOST requests to a host at once, times out,
// and backs off and retries a 429 or 5xx. It sends the HTTP client's own User-Agent and claims to be nothing else.

export const MAX_PER_HOST = 2;

// The list's own site, never visited: its links aren't employers' ads. (Other job sites are left out by verifyAd.)
const NEVER_HOSTS = /(^|\.)workopia\.io$/i;

// Hosts a guess built from list text must never reach: IP literals, localhost, and names only a private network has.
export function isPublicHost(host: string): boolean {
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":")) return false; // a bare name, an IPv4 or IPv6 literal
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|invalid|test|example|svc|arpa)$/.test(h)) return false;
  return !NEVER_HOSTS.test(h);
}
const TIMEOUT_MS = 20_000;
const RETRIES = 3;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_WAIT_MS = 60_000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 5_000_000; // a page bigger than this isn't a job ad

export type PoliteResult =
  | { ok: true; status: number; url: string; text: string; contentType: string }
  | { ok: false; status?: number; reason: string; transient: boolean };

interface PoliteOptions {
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
// Paths and rules are compared with their percent-encoding decoded, so "/%61dmin" is "/admin".
export function robotsAllow(rules: Robots, pathAndQuery: string): boolean {
  if (rules === "all") return true;
  if (rules === "none") return false;
  const path = normalisePath(pathAndQuery);
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of rules) {
    const pattern = normalisePath(rule.pattern);
    if (!wildcardMatch(pattern, path)) continue;
    if (!best || pattern.length > best.length || (pattern.length === best.length && rule.allow))
      best = { allow: rule.allow, length: pattern.length };
  }
  return best ? best.allow : true;
}

// One spelling of a path: escaped unreserved characters decoded ("%61" -> "a"), other escapes upper-cased, and
// non-ASCII characters escaped as UTF-8. An escaped "*" or "$" stays escaped, so it can't become a wildcard or an end.
function normalisePath(text: string): string {
  return text
    .replace(/%([0-9a-f]{2})/gi, (escaped, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9._~-]/.test(char) ? char : escaped.toUpperCase();
    })
    .replace(/[^\x00-\x7f]/gu, (char) => encodeURIComponent(char));
}

// Whether a robots.txt pattern matches the start of a path (the whole path when it ends in "$"), in linear time: a
// regex with one ".*" per "*" backtracks exponentially on a rule like "/*a*a*a*a*X", and the rules are a site's to write.
function wildcardMatch(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  if (parts.length === 1) return !anchored || at === path.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  const last = parts.at(-1)!;
  if (!anchored) return path.indexOf(last, at) !== -1;
  return path.length - last.length >= at && path.endsWith(last);
}

// An origin's robots.txt, fetched once per ROBOTS_TTL_MS.
export async function robotsFile(origin: string): Promise<RobotsFile> {
  const cached = robotsCache.get(origin);
  if (cached && Date.now() - (await cached).at < ROBOTS_TTL_MS) return cached;
  const file = (async (): Promise<RobotsFile> => {
    // RFC 9309: up to five redirects are followed for robots.txt itself, one host's slot at a time.
    // Each hop must be a web link to a public site that isn't the list's, as in politeGet; one that isn't is no answer.
    let res = await limited(hostKey(new URL(origin)), () => send(`${origin}/robots.txt`, { timeoutMs: 10_000 }));
    for (let hops = 0; "redirect" in res && hops < MAX_REDIRECTS; hops++) {
      const next = res.redirect;
      if (!isWebLinkToPublicSite(next)) {
        res = { ok: false, reason: `robots.txt redirects to ${next.href}`, transient: false };
        break;
      }
      res = await limited(hostKey(next), () => send(next.href, { timeoutMs: 10_000 }));
    }
    if ("redirect" in res) res = { ok: false, status: res.status, reason: "too many redirects", transient: true };
    const at = Date.now();
    if (res.ok) return { rules: parseRobots(res.text), status: res.status, text: res.text, at };
    // RFC 9309: a 4xx means there are no rules; a 5xx or no answer means assume everything is disallowed. A 429 asks us
    // to slow down rather than saying there are no rules, so it disallows everything too.
    const status = res.status ?? null;
    return { rules: status !== null && status >= 400 && status < 500 && status !== 429 ? "all" : "none", status, text: "", at };
  })();
  robotsCache.set(origin, file);
  return file;
}

export async function allowedByRobots(url: string): Promise<boolean> {
  const parsed = new URL(url);
  return robotsAllow((await robotsFile(parsed.origin)).rules, parsed.pathname + parsed.search);
}

// ---- per-host limit ----

// One host however it's written: "Acme.com." and "acme.com:443" share acme.com's slots.
function hostKey(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.+$/, "");
}

function isWebLinkToPublicSite(url: URL): boolean {
  return (url.protocol === "https:" || url.protocol === "http:") && isPublicHost(url.hostname);
}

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
// host's robots.txt. Each request holds its host's slot only while it's sent: a redirect to another host waits for that
// host's slot with nothing held, so two hosts redirecting to each other can't wait on each other forever.
export async function politeGet(url: string, options: PoliteOptions = {}): Promise<PoliteResult> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return { ok: false, reason: `not a URL: ${url}`, transient: false };
  }
  for (let hops = 0; ; hops++) {
    if (current.protocol !== "https:" && current.protocol !== "http:") return { ok: false, reason: "not a web link", transient: false };
    if (!isWebLinkToPublicSite(current)) return { ok: false, reason: `not a public site: ${current.hostname}`, transient: false };
    if (!(await allowedByRobots(current.href))) {
      const what = hops === 0 ? current.host + current.pathname : `the redirect to ${current.href}`;
      return { ok: false, reason: `robots.txt disallows ${what}`, transient: false };
    }
    const res = await getOnce(current, options);
    if (!("redirect" in res)) return res;
    if (hops >= MAX_REDIRECTS) return { ok: false, status: res.status, reason: "too many redirects", transient: false };
    current = res.redirect;
  }
}

// One URL, retried on 429 and 5xx, without following a redirect.
async function getOnce(url: URL, options: PoliteOptions): Promise<PoliteResult | { redirect: URL; status: number }> {
  const retries = options.retries ?? RETRIES;
  for (let attempt = 0; ; attempt++) {
    const res = await limited(hostKey(url), () => send(url.href, options));
    if ("redirect" in res || res.ok || !res.transient || res.status === undefined || attempt >= retries) return res;
    await sleep(Math.min(Math.max(FIRST_RETRY_MS * 2 ** attempt, res.retryAfterMs ?? 0), MAX_RETRY_WAIT_MS));
  }
}

async function send(
  url: string,
  options: PoliteOptions,
): Promise<(PoliteResult & { retryAfterMs?: number }) | { redirect: URL; status: number }> {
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
    try {
      return { redirect: new URL(res.headers.get("location")!, url), status: res.status };
    } catch {
      return { ok: false, status: res.status, reason: "redirect to a bad URL", transient: false };
    }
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
    // Read as it arrives and stop at the limit: a body without a declared length could otherwise be any size.
    const text = await readUpTo(res, MAX_BODY_BYTES);
    if (text === null) return { ok: false, status: res.status, reason: "response too large", transient: false };
    return { ok: true, status: res.status, url, text: text.replaceAll("\0", ""), contentType: res.headers.get("content-type") ?? "" };
  } catch (err) {
    return { ok: false, reason: `reading the response failed: ${errorMessage(err)}`, transient: true };
  }
}

async function readUpTo(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
