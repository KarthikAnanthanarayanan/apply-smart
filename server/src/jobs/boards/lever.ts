import { setTimeout as sleep } from "node:timers/promises";
import {
  getJsonRetrying,
  isRecord,
  jobDate,
  PAGE_INTERVAL_MS,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, hiringOrganization, jobPageOn, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

// A page of postings: the whole list of a big board (Jobgether's is 55MB) took longer than the request timeout.
const PAGE_SIZE = 100;
const MAX_PAGES = 100; // 10,000 postings
// Lever builds a big board's list before sending its first page, even a page of it: Jobgether's took 26s.
const TIMEOUT_MS = 60_000;

// A board on Lever's EU instance is stored as "eu/{slug}": its API and pages are on their own hosts, which don't know
// the global instance's boards, nor it theirs.
function leverHosts(companyBoardId: string): { api: string; jobs: string; slug: string } {
  const eu = companyBoardId.startsWith("eu/");
  return {
    api: eu ? "api.eu.lever.co" : "api.lever.co",
    jobs: eu ? "jobs.eu.lever.co" : "jobs.lever.co",
    slug: eu ? companyBoardId.slice(3) : companyBoardId,
  };
}

export async function fetchJobs(companyBoardId: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<FetchJobsResult> {
  const { api, jobs: jobsHost, slug } = leverHosts(companyBoardId);
  const postings = new Map<unknown, Record<string, unknown>>(); // by id: one that moved between pages comes twice
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_SIZE} jobs` }; // closing the rest would be wrong
    if (page > 0) await wait(PAGE_INTERVAL_MS);
    const res = await getJsonRetrying(
      `https://${api}/v0/postings/${encodeURIComponent(slug)}?mode=json&skip=${page * PAGE_SIZE}&limit=${PAGE_SIZE}`,
      undefined,
      TIMEOUT_MS,
    );
    if (!res.ok) return res;
    if (!Array.isArray(res.body)) return unexpectedShape("an array of postings");
    for (const posting of records(res.body)) postings.set(posting.id, posting);
    if (res.body.length < PAGE_SIZE) break;
  }

  const jobs = [...postings.values()].flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.text);
    if (!valid) return [];
    const categories = isRecord(job.categories) ? job.categories : {};
    // allLocations lists every location, the primary one included.
    const allLocations = Array.isArray(categories.allLocations) ? categories.allLocations.map(stringOrNull) : [];
    const location = stringOrNull(categories.location) ?? allLocations[0] ?? null;
    // country is the primary location's ISO code, so with the location's text it makes a structured address.
    const country = stringOrNull(job.country);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob(
          {
            locations: [{ address: country && joinAddress(location, country), text: location }, ...allLocations.map((text) => ({ text }))],
          },
          companyBoardId,
        ),
        ...withMetadata("lever", job, valid.title),
        applyUrl: stringOrNull(job.hostedUrl),
        // Lever gives only createdAt, the posting date.
        updatedAt: jobDate(null, job.createdAt),
        raw: job,
      },
    ];
  });
  // The postings API has no company name. A job's page names its hiring organisation in its JSON-LD, and the board's
  // page is titled with it: <title>Megaport</title>.
  const jobPage = jobPageOn(jobs, jobsHost);
  return withCompanyName(jobs, [
    [
      "hiring organisation",
      jobPage &&
        (async () => {
          const html = await getText(jobPage);
          return html && hiringOrganization(html);
        }),
    ],
    [
      "page",
      async () => {
        const html = await getText(`https://${jobsHost}/${encodeURIComponent(slug)}`);
        return html && pageName(html);
      },
    ],
  ]);
}
