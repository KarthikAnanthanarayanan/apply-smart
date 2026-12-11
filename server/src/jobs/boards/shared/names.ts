import { setTimeout as sleep } from "node:timers/promises";
import { elements } from "./html.js";
import { decodeEntities } from "../../ingest/jobDescription.js";
import { isRecord, knownBoard, stringOrNull, getTextRetrying, type AtsJob, type FetchJobsResult, type NameKind } from "./http.js";
import { numberSettings } from "../../../shared/env.js";

// Fetches a page's text, or null when it can't. For a board's name, which no fetch fails over.
export async function getText(url: string): Promise<string | null> {
  const res = await getTextRetrying(url, 0);
  return res.ok ? res.body : null;
}

// A request for the name read from url's page: pageName for a careers page, hiringOrganization for a job's.
export function nameOnPage(url: string, read: (html: string) => string | null): () => Promise<string | null> {
  return async () => {
    const html = await getText(url);
    return html && read(html);
  };
}

// The pause before each of a board's extra requests for its name, replaceable in tests.
export const pacing = { wait: (ms: number): Promise<unknown> => sleep(ms) };

type Found = string | null | undefined;
// The kind of source, and a name the board already gave or a request for one. A request may say its own kind.
type NameSource = [NameKind, Found | (() => Promise<Found | { name: Found; kind: NameKind }>)];

// The jobs with the first acceptable name from sources, tried in order. A request waits BOARD_PAGE_INTERVAL_MS first, so the
// host still gets at most one a second, and is only sent while no earlier source gave a name. Only for a board with an
// Australian job: neither discovery nor the sync keeps the name of any other.
export async function withCompanyName(jobs: AtsJob[], sources: NameSource[]): Promise<FetchJobsResult> {
  if (!jobs.some((job) => job.country !== null)) return { ok: true, jobs };
  for (const [kind, source] of sources) {
    let found: Found | { name: Found; kind: NameKind };
    if (typeof source === "function") {
      // A source that sends a request is asked only when the name is wanted: the sync keeps any name but a placeholder.
      if (knownBoard.getStore()?.wantsName === false) continue;
      await pacing.wait(numberSettings.boardPageIntervalMs());
      found = await source().catch(() => null);
    } else found = source;
    const [value, foundKind] = found && typeof found === "object" ? [found.name, found.kind] : [found, kind];
    const companyName = acceptName(value);
    if (companyName) return { ok: true, jobs, companyName, companyNameSource: foundKind };
  }
  return { ok: true, jobs };
}

// The first Australian job's link, when it's on host: the job page whose JSON-LD names the hiring organisation.
export function jobPageOn(jobs: AtsJob[], host: string): string | null {
  const url = jobs.find((job) => job.country !== null && job.applyUrl)?.applyUrl;
  try {
    return url && new URL(url).hostname === host ? url : null;
  } catch {
    return null;
  }
}

// Words that only ever label a careers site, never name a company: a name made of nothing else is a site's label.
const LABEL_WORDS = new Set(
  (
    "careers career jobs job external ext internal private search corporate global apac anz emea site sites portal " +
    "board boards page home current open openings opportunities opportunity positions roles vacancies join us our " +
    "team the with at for and of in to lateral campus early experienced professionals employment channel hiring " +
    "recruiting recruitment apply explore welcome work life talent community network main default all title untitled"
  ).split(" "),
);
// Phrases that mark a board's label, whatever else it says: "Third-Party Job Posts", "Teneo external feed for
// LinkedIn", "Referral Board", "Not yet known" (a Workday hiring organisation), "Default Company for Australia".
const LABEL_PHRASES = /\b(job posts?|feed|linkedin|referrals?|third[- ]party|not yet known|default company|job board)\b/i;

// A name that could be a company's, or null: cleaned (cleanName), its careers page affixes and a trailing region label
// ("STACK Infrastructure APAC", "SpaceX Global") dropped, and not a site label, a Workday board id or a code ("AU002",
// "1000").
export function acceptName(value: unknown): string | null {
  const cleaned = cleanName(value);
  const name = cleaned && withoutPageAffixes(cleaned).replace(/\s+(apac|anz|emea|global)$/i, "");
  if (!name) return null;
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0 || words.every((word) => LABEL_WORDS.has(word))) return null;
  if (LABEL_PHRASES.test(name)) return null;
  if (/\.wd\d|\//.test(name) || /^\d+$/.test(name) || /^[A-Z]{1,5}\d{2,}$/.test(name)) return null;
  return name;
}

// What a careers page's title adds to the company's name, at the start or the end.
const PAGE_AFFIXES = [
  /\s*[|–—:-]\s*(workday|greenhouse|lever|ashby|bamboohr|teamtailor|workable|smartrecruiters|rippling|jobadder|careers?|jobs?|current openings)\s*$/i,
  /^(careers?|jobs?|current openings|job openings|open (positions|roles)|vacancies|opportunities|work|life|trabajos|empleos|vacatures|karriere|stellenangebote|offres d'emploi)\s+(at|with|@|bei|bij|chez|en)(\s+|$)/i,
  /\s+(careers?|jobs?|job board|careers? (site|page|portal)|jobs portal|job openings|current openings)\s*$/i,
];

// "Careers at Habitat" -> "Habitat", "Kaseya Careers" -> "Kaseya", "Megaport | Lever" -> "Megaport",
// "Join the ALS Team!" -> "ALS".
export function withoutPageAffixes(title: string): string {
  let name = title.replace(/^join (the )?(.+?) team!?$/i, "$2").trim();
  for (let previous = ""; previous !== name; ) {
    previous = name;
    for (const affix of PAGE_AFFIXES) name = name.replace(affix, "").trim();
  }
  return name;
}

// A careers page's name: its og:site_name, og:title or <title>, the first that's acceptable.
export function pageName(html: string): string | null {
  for (const text of [metaContent(html, "og:site_name"), metaContent(html, "og:title"), pageTitle(html)]) {
    const name = acceptName(text);
    if (name) return name;
  }
  return null;
}

// The hiring organisation's name in a job page's schema.org JSON-LD (one node, a list or an @graph), or null.
export function hiringOrganization(html: string): string | null {
  for (const { open, inner } of elements(html, "script")) {
    if (inner === null || !/application\/ld\+json/i.test(open)) continue;
    let data: unknown;
    try {
      data = JSON.parse(inner);
    } catch {
      continue;
    }
    for (const node of Array.isArray(data) ? data : isRecord(data) && Array.isArray(data["@graph"]) ? data["@graph"] : [data]) {
      if (!isRecord(node)) continue;
      const org = node.hiringOrganization;
      const name = isRecord(org) ? stringOrNull(org.name) : stringOrNull(org);
      if (name) return name;
    }
  }
  return null;
}

// A legal form ending a name: "Wiz, Inc.", "Zip Co Limited", "EWOR GmbH", "Acme Pty Ltd", "Dingli Machinery Co.,ltd".
const LEGAL_SUFFIX =
  /,?\s+(inc|llc|gmbh|ltd|limited|pty\.?\s+ltd|pty\.?\s+limited|plc|co\.?,?\s*ltd|ag|se|kg|gmbh\s*&\s*co\.?\s*kg|b\.\s?v|bv|n\.\s?v|s\.\s?l|s\.\s?r\.\s?l|sas|sarl|a\/s|oy)\.?$/i;

// A name as one trimmed line with HTML entities decoded and no legal form, or null when nothing's left. Entities are
// decoded twice, as Workday encodes them twice ("Levi Strauss &amp;amp; Co."), invisible format characters (a
// left-to-right mark before "ConnectWise") are dropped, and underscores are spaces ("SpaceX_Global").
export function cleanName(value: unknown): string | null {
  const text = stringOrNull(value);
  if (!text) return null;
  const name = decodeEntities(decodeEntities(text))
    .replace(/\p{Cf}/gu, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEGAL_SUFFIX, "");
  return name === "" ? null : name;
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

export const MAX_NAME_WORDS = 6;

// The first run of words in texts that spells key ("Shell Energy" for "shellenergy"), or with prefix, the longest that
// spells at least MIN_PREFIX characters of its start ("Teneo" for "teneolinkedin"). Null when none does.
const MIN_PREFIX = 4;
export function spelledName(texts: (string | null)[], key: string, prefix = false): string | null {
  let best: { length: number; name: string } | null = null;
  for (const text of texts) {
    const words = (cleanName(text) ?? "").split(" ");
    for (let start = 0; start < words.length; start++) {
      if (wordKey(words[start]!) === "") continue;
      let spelled = "";
      for (let end = start; end < words.length && end < start + MAX_NAME_WORDS; end++) {
        const name = () => trimPunctuation(words.slice(start, end + 1).join(" "));
        // "Kohl's" spells "kohls" as well as "kohl".
        const possessive = spelled + words[end]!.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
        if (possessive === key)
          return words
            .slice(start, end + 1)
            .join(" ")
            .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
        spelled += wordKey(words[end]!);
        if (!key.startsWith(spelled)) break;
        if (spelled === key) return name();
        if (prefix && spelled.length >= MIN_PREFIX && spelled.length > (best?.length ?? 0)) best = { length: spelled.length, name: name() };
      }
    }
  }
  return best?.name ?? null;
}

// A word as it spells a board id: "Abbott's" -> "abbott", "Shell-Energy" -> "shellenergy", "Össur" -> "ossur".
export function wordKey(word: string): string {
  if (word === "&" || word === "+") return "and";
  return word
    .replace(/['’]s$/i, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// "Welcome to Simpro!" matched "Simpro!", and "Abbott's" is "Abbott".
export function trimPunctuation(name: string): string {
  return name.replace(/['’]s$/i, "").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
}
