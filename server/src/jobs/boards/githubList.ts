import { createHash } from "node:crypto";
import { withoutElements } from "./shared/html.js";
import { isRecord } from "./shared/http.js";
import { politeGet } from "../lists/politeFetch.js";
import { placeJob } from "../location/normalise.js";
import { employerKey, words } from "../lists/fuzzy.js";

// A GitHub repo that lists open roles at many employers (workopia/Australia-Graduate-Jobs). Its data/active.json names
// each role (employer, title, place); its README adds, per role, a link to the role's listing, two key-skill tags, a
// salary, and how long ago it was posted. Each role's ad is looked for on the employer's own site first
// (lists/resolveRoles.ts); a role whose ad isn't found is kept as the list gives it, with no description.

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const MAX_COMPANY_CHARS = 200;
const MAX_TITLE_CHARS = 300;
const MAX_LOCATION_CHARS = 200;
const MAX_CELL_CHARS = 200;
const DAY_MS = 24 * 60 * 60_000;

export interface ListRole {
  key: string; // the same role keeps its key from night to night
  ids: string[]; // the list's own ids for the role (more than one when it lists the same role twice)
  company: string; // "" when the list names no employer
  title: string;
  location: string | null;
  city: string | null;
  state: string | null;
  // Whether the list's place is a known Australian one (or the list names none). When it isn't ("Vienna", "Burnley"),
  // only an ad that is itself in Australia is kept.
  placeKnown: boolean;
  link: string | null; // the role's listing, from the README's Apply link, without tracking parameters
  skills: string[]; // the README's key skills, as written
  salary: string | null; // the README's salary, unless it marks it as its own estimate
  postedAt: string | null; // from the README's age ("3d") and the list's date
}

type ListRead =
  | { ok: true; roles: ListRole[]; source: "active.json" | "README.md"; unparsed: number }
  | { ok: false; reason: string; status?: number };

const raw = (repo: string, file: string) => `https://raw.githubusercontent.com/${repo}/HEAD/${file}`;
// The repo's files, through the same robots.txt-obeying, per-host-limited client as every other request.
const fetchFile = (url: string) => politeGet(url, { accept: "text/plain, application/json" });

// Every role the list names: data/active.json, or the README's tables when that file is missing or isn't the shape it
// should be. The README's details (link, skills, salary, age) are joined to each role by the list's id for it.
export async function readListRoles(repo: string, now = Date.now()): Promise<ListRead> {
  if (!REPO.test(repo)) return { ok: false, reason: `"${repo}" isn't a GitHub repo (owner/name)` };
  let source: "active.json" | "README.md" = "active.json";

  const data = await fetchFile(raw(repo, "data/active.json"));
  if (!data.ok && data.status !== 404) return data; // a timeout or 5xx: try again next night rather than read a fallback
  let read = data.ok ? parseActiveJson(data.text) : null;
  const readme = await fetchFile(raw(repo, "README.md"));
  if (!readme.ok && (readme.status !== 404 || !read)) return readme;
  const listedAt = read?.asOf ?? now;
  const details = readme.ok ? parseReadmeTables(readme.text, listedAt) : { rows: [], unparsed: 0 };
  if (!read) {
    console.warn(`github_list/${repo}: data/active.json ${data.ok ? "isn't valid" : "is missing"}, reading README.md`);
    source = "README.md";
    if (details.rows.length === 0) return { ok: false, reason: "README.md has no table of roles: its format may have changed" };
    read = { rows: details.rows, unparsed: details.unparsed, asOf: listedAt };
  }
  const byId = new Map(details.rows.flatMap((row) => (row.id ? [[row.id, row] as const] : [])));

  const roles = new Map<string, ListRole>();
  for (const row of read.rows) {
    const key = roleKey(row.company, row.title, row.location);
    const same = roles.get(key);
    if (same) {
      if (row.id) same.ids.push(row.id);
      continue;
    }
    const extra = (row.id ? byId.get(row.id) : undefined) ?? row;
    roles.set(key, {
      key,
      ids: row.id ? [row.id] : [],
      company: row.company,
      title: row.title,
      location: row.location,
      ...listedPlace(row.location, row.company),
      link: extra.link ?? null,
      skills: extra.skills ?? [],
      salary: extra.salary ?? null,
      postedAt: extra.postedAt ?? null,
    });
  }
  return { ok: true, roles: [...roles.values()], source, unparsed: read.unparsed };
}

// Every role the list names, as the coverage check counts them: each id in data/active.json, readable or not (or
// each README row's, when that file is missing), with what the list says it is.
export async function listEntries(
  repo: string,
): Promise<{ ok: true; entries: { id: string; label: string }[] } | { ok: false; reason: string; status?: number }> {
  if (!REPO.test(repo)) return { ok: false, reason: `"${repo}" isn't a GitHub repo (owner/name)` };
  const data = await fetchFile(raw(repo, "data/active.json"));
  if (!data.ok && data.status !== 404) return data;
  const read = data.ok ? parseActiveJson(data.text) : null;
  if (data.ok && read) {
    const jobs = (JSON.parse(data.text) as { jobs: Record<string, unknown> }).jobs;
    return {
      ok: true,
      entries: Object.entries(jobs).map(([id, entry]) => ({
        id: isRecord(entry) && typeof entry.id === "string" && entry.id ? entry.id : id,
        label: isRecord(entry) ? `${cleanText(String(entry.company ?? ""))}: ${cleanText(String(entry.role ?? ""))}` : id,
      })),
    };
  }
  const readme = await fetchFile(raw(repo, "README.md"));
  if (!readme.ok) return readme;
  const rows = parseReadmeTables(readme.text, Date.now()).rows;
  if (rows.length === 0) return { ok: false, reason: "README.md has no table of roles: its format may have changed" };
  return {
    ok: true,
    entries: rows.map((row) => ({ id: row.id ?? roleKey(row.company, row.title, row.location), label: `${row.company}: ${row.title}` })),
  };
}

export interface ListedRow {
  id: string | null; // the list's id for the role
  company: string;
  title: string;
  location: string | null;
  link?: string | null;
  skills?: string[];
  salary?: string | null;
  postedAt?: string | null;
}

// {"asOf": ..., "count": N, "jobs": {"<id>": {"company", "role", "location"}}}, or null when it isn't that shape.
// asOf: the list's date, in ms (the README's ages count back from it).
export function parseActiveJson(text: string): { rows: ListedRow[]; unparsed: number; asOf: number | null } | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || !isRecord(data.jobs)) return null;
  const entries = Object.entries(data.jobs);
  // A count that disagrees with the jobs present means the file was cut off or changed shape.
  if (typeof data.count === "number" && data.count !== entries.length) return null;
  const rows: ListedRow[] = [];
  let unparsed = 0;
  for (const [id, entry] of entries) {
    const row = isRecord(entry) ? cleanRole(entry.company, entry.role, entry.location) : null;
    if (row && isRecord(entry)) rows.push({ id: typeof entry.id === "string" && entry.id ? entry.id : id, ...row });
    else unparsed++;
  }
  if (entries.length > 0 && rows.length === 0) return null;
  const asOf = typeof data.asOf === "string" ? Date.parse(data.asOf) : NaN;
  return { rows, unparsed, asOf: Number.isNaN(asOf) ? null : asOf };
}

// The README's HTML tables, by their header cells: Company and Role, then Location, Salary, Key skills, Apply and Age
// when present. Tables without both of the first two (a legend) are skipped. A table under an "Inactive" or "Closed"
// heading lists roles that have closed: it and everything after it are left out. A company cell of "↳" is the row
// above's company. Each row's id is the last path segment of its Apply link; ages ("today", "3d", "2w") count back
// from listedAt.
export function parseReadmeTables(readme: string, listedAt: number): { rows: ListedRow[]; unparsed: number } {
  const rows: ListedRow[] = [];
  let unparsed = 0;
  const closedAt = readme.search(/^#+[^\n]*\b(inactive|closed)\b/im);
  const open = closedAt >= 0 ? readme.slice(0, closedAt) : readme;
  for (const [table] of open.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const header = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cleanText(m[1]!).toLowerCase());
    const col = (pattern: RegExp) => header.findIndex((h) => pattern.test(h));
    const [company, role, location] = [col(/^(company|employer)$/), col(/^(role|title|position)$/), col(/^location/)];
    const [salary, skills, apply, age] = [col(/^salary/), col(/skills/), col(/^(apply|link)/), col(/^(age|posted)/)];
    if (company < 0 || role < 0) continue;
    let previousCompany: string | null = null;
    for (const [, tr] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...tr!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]!);
      if (cells.length === 0) continue; // the header row
      // "↳" (or any cell with no name in it) under a company: another role at the same company.
      const sameAsAbove = previousCompany !== null && !/[\p{L}\p{N}]/u.test(cleanText(cells[company] ?? ""));
      const companyCell = sameAsAbove ? previousCompany : cells[company];
      const row = cleanRole(companyCell, cells[role], location >= 0 ? cells[location] : null);
      if (!row) {
        unparsed++;
        continue;
      }
      previousCompany = row.company;
      const link = apply >= 0 ? listingLink(cells[apply]!) : null;
      rows.push({
        id: link ? lastSegment(link) : null,
        ...row,
        link,
        skills: skills >= 0 ? skillTags(cells[skills]!) : [],
        salary: salary >= 0 ? statedSalary(cells[salary]!) : null,
        postedAt: age >= 0 ? postedFromAge(cleanText(cells[age]!), listedAt) : null,
      });
    }
  }
  return { rows, unparsed };
}

// A role needs a title; a role with no employer is kept with none (it can only be shown as the list gives it).
function cleanRole(
  company: unknown,
  title: unknown,
  location: unknown,
): { company: string; title: string; location: string | null } | null {
  const c = typeof company === "string" ? cleanText(company).slice(0, MAX_COMPANY_CHARS) : "";
  const t = typeof title === "string" ? cleanText(title).slice(0, MAX_TITLE_CHARS) : "";
  const l = typeof location === "string" ? cleanText(location).slice(0, MAX_LOCATION_CHARS) : "";
  if (!t || !/[\p{L}\p{N}]/u.test(t)) return null;
  return { company: /[\p{L}\p{N}]/u.test(c) ? c : "", title: t, location: l && !/^unknown/i.test(l) ? l : null };
}

// The cell's first web link, without utm_ tracking parameters, or null.
export function listingLink(cell: string): string | null {
  const href = cell.match(/<a\b[^>]*?\bhref\s*=\s*"([^"]{1,2000})"/i)?.[1]?.replaceAll("&amp;", "&");
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  for (const name of [...url.searchParams.keys()]) if (/^utm_/i.test(name)) url.searchParams.delete(name);
  return url.toString();
}

function lastSegment(link: string): string | null {
  return new URL(link).pathname.split("/").filter(Boolean).at(-1) ?? null;
}

// "Marketing, Writing" -> ["Marketing", "Writing"].
function skillTags(cell: string): string[] {
  return cleanText(cell)
    .slice(0, MAX_CELL_CHARS)
    .split(/\s*,\s*/)
    .filter((tag) => /[\p{L}\p{N}]/u.test(tag));
}

// A salary the list gives, as written ("$82,000/yr"), or null: none ("-", "See est. →") or one it marks with "*" as its
// own estimate ("A$50k–80k*").
function statedSalary(cell: string): string | null {
  const text = cleanText(cell).slice(0, MAX_CELL_CHARS);
  if (!/\d/.test(text) || text.includes("*") || /\best\b/i.test(text)) return null;
  return text;
}

// When the role was posted, as an ISO date: "today", "1d", "3w" or "2mo" before listedAt. Null for anything else.
export function postedFromAge(age: string, listedAt: number): string | null {
  const text = age.trim().toLowerCase();
  const m = text.match(/^(\d{1,3})\s*(h|d|w|mo)$/);
  const unitDays: Record<string, number> = { h: 0, d: 1, w: 7, mo: 30 };
  const days = text === "today" ? 0 : text === "yesterday" ? 1 : m ? Number(m[1]) * unitDays[m[2]!]! : null;
  if (days === null) return null;
  return new Date(new Date(listedAt - days * DAY_MS).toISOString().slice(0, 10)).toISOString();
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
