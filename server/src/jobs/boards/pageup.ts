import { validJob, type AtsJob, type FetchDescriptionResult, type FetchJobsResult } from "./shared/http.js";
import { elements } from "./shared/html.js";
import { cleanName, pageTitle } from "./shared/names.js";
import { withMetadata } from "../metadata.js";
import { placeJob, saysElsewhere } from "../location/normalise.js";
import { htmlToText } from "../ingest/jobDescription.js";
import { politeGet, type PoliteOptions, type PoliteResult } from "../lists/politeFetch.js";

// PageUp's public career sites (careers.pageuppeople.com/{client}/{site}/en/listing/): a table of jobs, 100 a page,
// with a "More Jobs" button while there are more. The board id is "{client}/{site}" ("513/cw"). Every request goes
// through the robots-obeying client; careers.pageuppeople.com's robots.txt disallows only its test sites.
const HOST = "https://careers.pageuppeople.com";
const PAGE_ITEMS = 100;
const MAX_PAGES = 20;
const BOARD_ID = /^(\d+)\/([a-z0-9]+)$/i;

export type Get = (url: string, options?: PoliteOptions) => Promise<PoliteResult>;

export async function fetchJobs(companyBoardId: string, get: Get = politeGet): Promise<FetchJobsResult> {
  const board = BOARD_ID.exec(companyBoardId);
  if (!board) return { ok: false, reason: `not a PageUp board id: ${companyBoardId}` };
  const base = `${HOST}/${board[1]}/${board[2]}/en`;
  const jobs: AtsJob[] = [];
  const seen = new Set<string>();
  let companyName: string | undefined;
  for (let page = 1; ; page++) {
    // A page that doesn't load fails the fetch: a job on it must not be closed for it.
    const res = await get(`${base}/listing/?page=${page}&page-items=${PAGE_ITEMS}`, { accept: "text/html" });
    if (!res.ok) return { ok: false, reason: res.reason, status: res.status };
    if (page === 1) {
      if (!/id="search-results-content"/.test(res.text)) return { ok: false, reason: "not a PageUp job listing" };
      companyName = cleanName(pageTitle(res.text)?.match(/\bjobs at (.+)$/i)?.[1]) ?? undefined;
    }
    for (const listed of readListing(res.text, companyBoardId)) {
      if (seen.has(listed.id)) continue;
      seen.add(listed.id);
      jobs.push(toJob(listed, base));
    }
    if (!hasMorePages(res.text, page)) break;
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_ITEMS} jobs` };
  }
  // PageUp clients name their own sites' places ("Clayton campus", "Parkville"): on a board with jobs placed in
  // Australia, a place that isn't clearly abroad is read as Australian.
  if (jobs.some((job) => job.country === "Australia")) {
    for (const job of jobs) {
      const location = typeof job.raw.location === "string" ? job.raw.location : null;
      if (job.country !== null || saysElsewhere(siteName(location))) continue;
      const place = placeJob({ locations: [{ text: `${siteName(location) ?? ""}, Australia` }] });
      Object.assign(job, place.country ? place : { city: null, state: null, country: "Australia" });
    }
  }
  return companyName ? { ok: true, jobs, companyName, companyNameSource: "page" } : { ok: true, jobs };
}

export interface ListedJob {
  id: string;
  slug: string;
  title: string;
  location: string | null;
  salary: string | null;
  closes: string | null;
  summary: string | null;
}

// Each job is a row: <a class="job-link" href="/{client}/{site}/en/job/{id}/{slug}">title</a>, then cells for the
// location, level or salary and closing time, and a summary row after it.
export function readListing(html: string, companyBoardId: string): ListedJob[] {
  const jobs: ListedJob[] = [];
  const rows = [...elements(html, "tr")].map((row) => ({ open: row.open, inner: row.inner ?? "" }));
  rows.forEach((row, i) => {
    const link = [...elements(row.inner, "a")].find((a) => /\bclass\s*=\s*["'][^"']*\bjob-link\b/i.test(a.open));
    const href = link?.open.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    const [, id, slug] = href.match(new RegExp(`^/${companyBoardId.replace("/", "\\/")}/en/job/(\\d+)/([^/?#"]*)`, "i")) ?? [];
    const valid = validJob(id, link?.inner ? htmlToText(link.inner) : null);
    if (!valid) return;
    const cells = [...elements(row.inner, "td")].map((cell) => htmlToText(cell.inner ?? ""));
    const next = rows[i + 1];
    const summary = next && /\bclass\s*=\s*["']summary["']/i.test(next.open) ? htmlToText(next.inner) : null;
    jobs.push({
      id: valid.id,
      slug: slug ?? "",
      title: valid.title,
      location: row.inner.match(/<span class="location">([^<]*)<\/span>/i)?.[1]?.trim() || null,
      salary: cells[2] || null,
      closes: row.inner.match(/<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i)?.[1] ?? null,
      summary: summary || null,
    });
  });
  return jobs;
}

// A place without the words for a part of it: "Clayton campus" -> "Clayton", "Malaysia campus" -> "Malaysia".
function siteName(location: string | null): string | null {
  return (
    location
      ?.replace(/\b(campus(es)?|site|precinct|office|cbd)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim() || null
  );
}

// Whether the page's "More Jobs" button offers the next page.
function hasMorePages(html: string, page: number): boolean {
  return new RegExp(`\\bmore-link\\b[^>]*\\bdata-page\\s*=\\s*["']${page + 1}["']`, "i").test(html);
}

function toJob(listed: ListedJob, base: string): AtsJob {
  const raw = { ...listed };
  return {
    boardJobId: listed.id,
    title: listed.title,
    ...placeJob({ locations: [{ text: listed.location }] }),
    ...withMetadata("pageup", raw, listed.title),
    applyUrl: `${base}/job/${listed.id}/${listed.slug}`,
    updatedAt: null, // the listing gives when a job closes, not when it was posted: ingestion dates it when first seen
    raw,
  };
}

// The ad on the job's own page: the content of <div id="job-content">, its nested blocks included.
export async function fetchDescription(companyBoardId: string, id: string, get: Get = politeGet): Promise<FetchDescriptionResult> {
  const board = BOARD_ID.exec(companyBoardId);
  if (!board || !/^\d+$/.test(id)) return { ok: false, reason: "not a PageUp job" };
  const res = await get(`${HOST}/${board[1]}/${board[2]}/en/job/${id}/`, { accept: "text/html" });
  if (!res.ok) return { ok: false, reason: res.reason, status: res.status };
  return { ok: true, description: blockContent(res.text, /<div\b[^>]*\bid\s*=\s*["']job-content["'][^>]*>/i) };
}

// The content of the element whose opening tag matches start, up to its own closing </div>, counting the <div>s
// inside it. One pass over the page.
export function blockContent(html: string, start: RegExp): string | null {
  const open = start.exec(html);
  if (!open) return null;
  const from = open.index + open[0].length;
  const tags = /<(\/?)div\b[^>]*>/gi;
  tags.lastIndex = from;
  let depth = 1;
  for (let tag; (tag = tags.exec(html)); ) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return html.slice(from, tag.index).trim() || null;
  }
  return null;
}
