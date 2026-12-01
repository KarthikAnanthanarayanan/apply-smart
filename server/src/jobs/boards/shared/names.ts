import { setTimeout as sleep } from "node:timers/promises";
import { PAGE_INTERVAL_MS, stringOrNull, TIMEOUT_MS, type AtsJob, type FetchJobsResult } from "./http.js";

// Fetches a page's text, or null when it can't. For a board's name, which no fetch fails over.
export async function getText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return await res.text();
  } catch {
    return null;
  }
}

// The pause before a board's extra request for its name, replaceable in tests.
export const pacing = { wait: (ms: number): Promise<unknown> => sleep(ms) };

// A board's name request, PAGE_INTERVAL_MS after its job requests so the host still gets at most one a second. Only for
// a board with an Australian job: neither discovery nor the sync keeps the name of any other.
export async function withCompanyName(
  jobs: AtsJob[],
  fetchName: () => Promise<string | null | undefined>,
): Promise<FetchJobsResult> {
  if (!jobs.some((job) => job.country !== null)) return { ok: true, jobs };
  await pacing.wait(PAGE_INTERVAL_MS);
  const companyName = cleanName(await fetchName().catch(() => null));
  return companyName ? { ok: true, jobs, companyName } : { ok: true, jobs };
}

// A legal form ending a name: "Wiz, Inc.", "Zip Co Limited", "EWOR GmbH", "Acme Pty Ltd".
const LEGAL_SUFFIX = /,?\s+(inc|llc|gmbh|ltd|limited|pty\.?\s+ltd|pty\.?\s+limited|plc)\.?$/i;

// A name as one trimmed line with HTML entities decoded and no legal form, or null when nothing's left. Entities are
// decoded twice, as Workday encodes them twice ("Levi Strauss &amp;amp; Co."), and invisible format characters (a
// left-to-right mark before "ConnectWise") are dropped.
export function cleanName(value: unknown): string | null {
  const text = stringOrNull(value);
  if (!text) return null;
  const name = decodeEntities(decodeEntities(text))
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEGAL_SUFFIX, "");
  return name === "" ? null : name;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== "#") return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
    const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

// The content of an HTML page's <meta property="og:title"> (or name=), or null.
export function metaContent(html: string, property: string): string | null {
  const escaped = property.replace(/[.:]/g, "\\$&");
  const tag = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i"))?.[0];
  return tag?.match(/content=(["'])(.*?)\1/i)?.[2] ?? null;
}

// An HTML page's <title>, or null.
export function pageTitle(html: string): string | null {
  return html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? null;
}
