import { createHash } from "node:crypto";
import { withoutElements } from "./shared/html.js";
import { isRecord } from "./shared/http.js";
import { politeGet } from "../lists/politeFetch.js";
import { placeJob } from "../location/normalise.js";
import { employerKey, words } from "../lists/fuzzy.js";

// A GitHub repo that lists open roles at many employers (workopia/Australia-Graduate-Jobs). It is read only for facts
// about each role: the employer's name, the title and the place. Nothing else is kept from it: not its descriptions,
// salaries, skills, ids or links. Each role's ad is then found on the employer's own site (lists/resolveRoles.ts),
// and that ad is what's saved.

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const MAX_COMPANY_CHARS = 200;
const MAX_TITLE_CHARS = 300;
const MAX_LOCATION_CHARS = 200;

export interface ListRole {
  key: string; // the same role keeps its key from night to night
  company: string;
  title: string;
  location: string | null;
  city: string | null;
  state: string | null;
  // Whether the list's place is a known Australian one (or the list names none). When it isn't ("Vienna", "Burnley"),
  // only an ad that is itself in Australia is kept.
  placeKnown: boolean;
}

type ListRead =
  | { ok: true; roles: ListRole[]; source: "active.json" | "README.md"; unparsed: number; closed: number }
  | { ok: false; reason: string; status?: number };

const raw = (repo: string, file: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${file}`;
// The repo's files, through the same robots.txt-obeying, per-host-limited client as every other request.
const fetchFile = (url: string) => politeGet(url, { accept: "text/plain, application/json" });

// The list's open Australian roles: data/active.json, or the README's tables when that file is missing or isn't the
// shape it should be. Roles README-Inactive.md lists are closed even if the data file still has them.
export async function readListRoles(repo: string): Promise<ListRead> {
  if (!REPO.test(repo)) return { ok: false, reason: `"${repo}" isn't a GitHub repo (owner/name)` };
  let source: "active.json" | "README.md" = "active.json";
  let read: { rows: RawRole[]; unparsed: number } | null = null;

  const data = await fetchFile(raw(repo, "data/active.json"));
  if (data.ok) read = parseActiveJson(data.text);
  else if (data.status !== 404) return data; // a timeout or 5xx: try again next night rather than read a fallback
  if (!read) {
    console.warn(`github_list/${repo}: data/active.json ${data.ok ? "isn't valid" : "is missing"}, reading README.md`);
    source = "README.md";
    const readme = await fetchFile(raw(repo, "README.md"));
    if (!readme.ok) return readme;
    read = parseReadmeTables(readme.text);
    if (read.rows.length === 0) return { ok: false, reason: "README.md has no table of roles: its format may have changed" };
  }

  const inactive = await fetchFile(raw(repo, "README-Inactive.md"));
  const closedKeys = new Set(
    inactive.ok ? parseReadmeTables(inactive.text, true).rows.map((r) => roleKey(r.company, r.title, r.location)) : [],
  );

  const roles = new Map<string, ListRole>();
  let closed = 0;
  for (const row of read.rows) {
    const key = roleKey(row.company, row.title, row.location);
    if (closedKeys.has(key)) {
      closed++;
      continue;
    }
    roles.set(key, { key, ...row, ...listedPlace(row.location, row.company) });
  }
  return { ok: true, roles: [...roles.values()], source, unparsed: read.unparsed, closed };
}

interface RawRole {
  company: string;
  title: string;
  location: string | null;
}

// {"asOf": ..., "count": N, "jobs": {"<id>": {"company", "role", "location"}}}, or null when it isn't that shape.
export function parseActiveJson(text: string): { rows: RawRole[]; unparsed: number } | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || !isRecord(data.jobs)) return null;
  const entries = Object.values(data.jobs);
  // A count that disagrees with the jobs present means the file was cut off or changed shape.
  if (typeof data.count === "number" && data.count !== entries.length) return null;
  const rows: RawRole[] = [];
  let unparsed = 0;
  for (const entry of entries) {
    const row = isRecord(entry) ? cleanRole(entry.company, entry.role, entry.location) : null;
    if (row) rows.push(row);
    else unparsed++;
  }
  if (entries.length > 0 && rows.length === 0) return null;
  return { rows, unparsed };
}

// The README's HTML tables, by their header cells: Company, Role and Location. Tables without both of the first two
// (a legend) are skipped, and so are cells the list fills with its own content (salary, skills, links). A table under
// an "Inactive" or "Closed" heading lists roles that have closed: it and everything after it are left out, unless
// closed roles are what's wanted (README-Inactive.md).
export function parseReadmeTables(readme: string, closedToo = false): { rows: RawRole[]; unparsed: number } {
  const rows: RawRole[] = [];
  let unparsed = 0;
  const closedAt = closedToo ? -1 : readme.search(/^#+[^\n]*\b(inactive|closed)\b/im);
  const open = closedAt >= 0 ? readme.slice(0, closedAt) : readme;
  for (const [table] of open.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const header = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cleanText(m[1]!).toLowerCase());
    const col = (pattern: RegExp) => header.findIndex((h) => pattern.test(h));
    const [company, role, location] = [col(/^(company|employer)$/), col(/^(role|title|position)$/), col(/^location/)];
    if (company < 0 || role < 0) continue;
    for (const [, tr] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...tr!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]!);
      if (cells.length === 0) continue; // the header row
      const row = cleanRole(cells[company], cells[role], location >= 0 ? cells[location] : null);
      if (row) rows.push(row);
      else unparsed++;
    }
  }
  return { rows, unparsed };
}

function cleanRole(company: unknown, title: unknown, location: unknown): RawRole | null {
  const c = typeof company === "string" ? cleanText(company).slice(0, MAX_COMPANY_CHARS) : "";
  const t = typeof title === "string" ? cleanText(title).slice(0, MAX_TITLE_CHARS) : "";
  const l = typeof location === "string" ? cleanText(location).slice(0, MAX_LOCATION_CHARS) : "";
  if (!c || !t || !/[\p{L}\p{N}]/u.test(c) || !/[\p{L}\p{N}]/u.test(t)) return null;
  return { company: c, title: t, location: l && !/^unknown/i.test(l) ? l : null };
}

// Text with no HTML, markdown, emoji or control characters: what's left can't run or render as anything but text.
export function cleanText(value: string): string {
  return withoutElements(withoutElements(value, "script"), "style")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<[^>]*>?/g, " ")
    .replace(
      /&(amp|lt|gt|quot|#39|apos|nbsp);/g,
      (_, e: string) => ({ amp: "&", lt: " ", gt: " ", quot: '"', "#39": "'", apos: "'", nbsp: " " })[e]!,
    )
    .replace(/&#?[a-z0-9]+;/gi, " ")
    .replace(/!?\[([^[\]\n]{0,500})\]\([^()\n]{0,2000}\)/g, "$1") // bounded, no nesting: stray brackets can't rescan the text
    .replace(/(\*\*|__|~~|`+|^#+\s*|^>\s*)/gm, "")
    .replace(/[<>]/g, " ")
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}️​-‍⁠]/gu, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The same employer, title and place give the same key, however the list writes their case or spacing.
export function roleKey(company: string, title: string, location: string | null): string {
  const key = [employerKey(company), words(title).join(" "), words(location ?? "").join(" ")].join("|");
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

// The role's Australian city and state as the list gives them. The list is of Australian roles and names places as
// "Sydney", "Victoria" or "Malaga WA 6090", so each is read as a place in Australia: one that isn't a known place there
// ("Vienna") has no city or state, and placeKnown false.
export function listedPlace(location: string | null, company: string): { city: string | null; state: string | null; placeKnown: boolean } {
  const places = (location ?? "").split(/\s*[;/]\s*|\s+\+\d+$|\s+or\s+/i).filter(Boolean);
  if (places.length === 0 || places.every((p) => /^australia(-wide)?$|^remote$/i.test(p)))
    return { city: null, state: null, placeKnown: true };
  const place = placeJob({ locations: places.map((text) => ({ text: `${text}, Australia` })) }, company);
  const known = place.country === "Australia" && (place.city !== null || place.state !== null);
  return { city: known ? place.city : null, state: known ? place.state : null, placeKnown: known };
}
