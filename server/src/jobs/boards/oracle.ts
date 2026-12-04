import {
  isRecord,
  records,
  stringOrNull,
  validJob,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { placeJob } from "../location/normalise.js";
import { politeGet, type PoliteOptions, type PoliteResult } from "../web/politeFetch.js";

// Oracle Recruiting Cloud career sites ({pod}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/{site}): a JavaScript
// page that reads the site's jobs from Oracle's public REST API, 100 at a time. The board id is "{pod}/{site}"
// ("ebuu.fa.ap1/CX", Westpac's). Every request goes through the robots-obeying client.
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const BOARD_ID = /^([a-z0-9-]+(?:\.[a-z0-9-]+){1,3})\/([A-Za-z0-9_]+)$/i;

export type Get = (url: string, options?: PoliteOptions) => Promise<PoliteResult>;

function api(pod: string): string {
  return `https://${pod.toLowerCase()}.oraclecloud.com/hcmRestApi/resources/latest`;
}

export async function fetchJobs(companyBoardId: string, get: Get = politeGet): Promise<FetchJobsResult> {
  const board = BOARD_ID.exec(companyBoardId);
  if (!board) return { ok: false, reason: `not an Oracle Recruiting board id: ${companyBoardId}` };
  const [, pod, site] = board as unknown as [string, string, string];
  const jobs: AtsJob[] = [];
  const seen = new Set<string>();
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_SIZE} jobs` };
    const finder = `findReqs;siteNumber=${site},limit=${PAGE_SIZE},offset=${page * PAGE_SIZE},sortBy=POSTING_DATES_DESC`;
    const url = `${api(pod)}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`;
    // A page that doesn't load fails the fetch: a job on it must not be closed for it.
    const res = await read(get, url);
    if (!res.ok) return res;
    const search = isRecord(res.data) ? records(res.data.items)[0] : undefined;
    const total = search?.TotalJobsCount;
    const listed = search && Array.isArray(search.requisitionList) ? records(search.requisitionList) : null;
    if (typeof total !== "number" || !listed) return { ok: false, reason: "Oracle's job list has changed shape" };
    for (const requisition of listed) {
      const job = toJob(requisition, pod, site);
      if (job && !seen.has(job.boardJobId)) {
        seen.add(job.boardJobId);
        jobs.push(job);
      }
    }
    if (listed.length < PAGE_SIZE || (page + 1) * PAGE_SIZE >= total) break;
  }
  return { ok: true, jobs };
}

async function read(get: Get, url: string): Promise<{ ok: true; data: unknown } | { ok: false; reason: string; status?: number }> {
  const res = await get(url, { accept: "application/json" });
  if (!res.ok) return { ok: false, reason: res.reason, status: res.status };
  try {
    return { ok: true, data: JSON.parse(res.text) };
  } catch {
    return { ok: false, reason: "Oracle's answer wasn't JSON" };
  }
}

export function toJob(requisition: Record<string, unknown>, pod: string, site: string): AtsJob | null {
  const valid = validJob(requisition.Id, requisition.Title);
  if (!valid || !/^\d+$/.test(valid.id)) return null;
  const secondary = records(requisition.secondaryLocations).flatMap((place) => stringOrNull(place.Name) ?? []);
  const raw = {
    id: valid.id,
    title: valid.title,
    posted_date: stringOrNull(requisition.PostedDate),
    location: stringOrNull(requisition.PrimaryLocation),
    country: stringOrNull(requisition.PrimaryLocationCountry),
    secondary_locations: secondary,
    workplace_type: stringOrNull(requisition.WorkplaceType),
    job_schedule: stringOrNull(requisition.JobSchedule),
  };
  return {
    boardJobId: valid.id,
    title: valid.title,
    ...placeJob({ locations: [raw.location, ...secondary].map((text) => ({ text })) }),
    ...withMetadata("oracle", raw, valid.title),
    applyUrl: `https://${pod.toLowerCase()}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/${site}/job/${valid.id}`,
    updatedAt: raw.posted_date ? `${raw.posted_date}T00:00:00.000Z` : null,
    raw,
  };
}

// The ad: its description, responsibilities and qualifications, from the job's detail record, each of the last two
// under its own heading so the ad's reader knows them for what the job involves and requires.
export async function fetchDescription(companyBoardId: string, id: string, get: Get = politeGet): Promise<FetchDescriptionResult> {
  const board = BOARD_ID.exec(companyBoardId);
  if (!board || !/^\d+$/.test(id)) return { ok: false, reason: "not an Oracle Recruiting job" };
  const url = `${api(board[1]!)}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${board[2]}`;
  const res = await read(get, url);
  if (!res.ok) return res;
  const detail = isRecord(res.data) ? records(res.data.items)[0] : undefined;
  if (!detail) return { ok: false, reason: "job not found", status: 404 };
  const parts = (
    [
      [null, detail.ExternalDescriptionStr],
      ["Responsibilities", detail.ExternalResponsibilitiesStr],
      ["Qualifications", detail.ExternalQualificationsStr],
    ] as const
  ).flatMap(([heading, value]) => {
    const text = stringOrNull(value);
    if (text === null) return [];
    return [heading ? `<h3>${heading}</h3>${text}` : text];
  });
  return { ok: true, description: parts.join("\n") || null };
}
