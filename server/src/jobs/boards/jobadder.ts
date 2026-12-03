import { getTextRetrying, jobDate, validJob, type AtsJob, type FetchDescriptionResult, type FetchJobsResult } from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { pageName, pageTitle, withCompanyName } from "./shared/names.js";
import { placeJob } from "../location/normalise.js";
import { htmlToText } from "../ingest/jobDescription.js";

const HOST = "https://clientapps.jobadder.com";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

// A careers page lists every job on one page: { id }/{ name } is the client's numeric id and its page's name. A client
// that doesn't exist, or a wrong name, still answers 200, with a page titled "clientapps.jobadder.com" and no jobs.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getTextRetrying(`${HOST}/${companyBoardId}`);
  if (!res.ok) return res;
  if (pageTitle(res.text)?.trim() === "clientapps.jobadder.com") return { ok: false, reason: "board not found (no careers page)" };

  const jobs = readJobList(res.text, companyBoardId).map(({ id, title, date, details }): AtsJob => {
    // details: category, sometimes a sub-category, then the location, then the work type.
    const location = details.length >= 2 ? details[details.length - 2]! : null;
    return {
      boardJobId: id,
      title,
      ...placeJob({ locations: [{ text: location }] }, companyBoardId),
      ...withMetadata("jobadder", { date, details }, title),
      applyUrl: `${HOST}/${companyBoardId}/${id}`,
      updatedAt: jobDate(null, date),
      raw: { id, title, date, details },
    };
  });
  return withCompanyName(jobs, [["page", pageName(res.text)]]);
}

interface ListedJob {
  id: string;
  title: string;
  date: string | null;
  details: string[];
}

// Each job is a card: <div class="pricing-item price_item2"><h2><a href="/{client}/{job id}/{slug}" class="viewjob">
// title</a></h2><h3><sub>02nd December, 2026</sub></h3><ul class="list"><li>...</li></ul>...</div>.
export function readJobList(html: string, companyBoardId: string): ListedJob[] {
  const jobs: ListedJob[] = [];
  const seen = new Set<string>();
  for (const [, card] of html.matchAll(/<div class="pricing-item price_item2">([\s\S]*?)<\/div>/g)) {
    const [, href, rawTitle] = card!.match(/<a href="([^"]+)"[^>]*class="viewjob"[^>]*>([\s\S]*?)<\/a>/) ?? [];
    const [, id] = href?.match(new RegExp(`^/${escapeRegExp(companyBoardId)}/(\\d+)(?:/|$)`, "i")) ?? [];
    const valid = validJob(id, rawTitle && htmlToText(rawTitle));
    if (!valid || seen.has(valid.id)) continue;
    seen.add(valid.id);
    const [, dateText] = card!.match(/<sub>([^<]*)<\/sub>/) ?? [];
    const details = [...card!.matchAll(/<li>(?:<i[^>]*><\/i>)?([\s\S]*?)<\/li>/g)].map(([, text]) => htmlToText(text!)).filter(Boolean);
    jobs.push({ id: valid.id, title: valid.title, date: listedDate(dateText ?? null), details });
  }
  return jobs;
}

// "02nd December, 2026" -> "2026-12-02T00:00:00.000Z", the day as listed.
export function listedDate(text: string | null): string | null {
  const [, day, month, year] = text?.trim().match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+),?\s+(\d{4})$/i) ?? [];
  const monthIndex = MONTHS.indexOf(month?.toLowerCase() ?? "");
  if (!day || monthIndex === -1) return null;
  const date = new Date(Date.UTC(Number(year), monthIndex, Number(day)));
  return date.getUTCDate() === Number(day) ? date.toISOString() : null;
}

// The ad on the job's own page, between its date and its apply button.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await getTextRetrying(`${HOST}/${companyBoardId}/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  const [, description] = res.text.match(/<sub>[^<]*<\/sub><\/h3>\s*<p class="job_snippet">([\s\S]*?)<\/p>\s*<a href="[^"]*\/apply"/) ?? [];
  return { ok: true, description: description?.trim() || null };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
