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
import { getText, hiringOrganization, jobPageOn, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

// A page of postings: the whole list of a big board (Jobgether's is 55MB) took longer than the request timeout.
const PAGE_SIZE = 100;
const MAX_PAGES = 100; // 10,000 postings
// Lever builds a big board's list before sending its first page, even a page of it: Jobgether's took 26s.
const TIMEOUT_MS = 60_000;

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const postings = new Map<unknown, Record<string, unknown>>(); // by id: one that moved between pages comes twice
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0) await sleep(PAGE_INTERVAL_MS);
    const res = await getJsonRetrying(
      `https://api.lever.co/v0/postings/${encodeURIComponent(companyBoardId)}?mode=json&skip=${page * PAGE_SIZE}&limit=${PAGE_SIZE}`,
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
            locations: [
              { address: country && joinAddress(location, country), text: location },
              ...allLocations.map((text) => ({ text })),
            ],
          },
          companyBoardId,
        ),
        remote: job.workplaceType === "remote",
        applyUrl: stringOrNull(job.hostedUrl),
        // Lever gives only createdAt, the posting date.
        updatedAt: jobDate(null, job.createdAt),
        raw: job,
      },
    ];
  });
  // The postings API has no company name. A job's page names its hiring organisation in its JSON-LD, and the board's
  // page is titled with it: <title>Megaport</title>.
  const jobPage = jobPageOn(jobs, "jobs.lever.co");
  return withCompanyName(jobs, [
    [
      "hiring organisation",
      jobPage &&
        (async () => {
          const html = await getText(jobPage);
          return html && hiringOrganization(html);
        }),
    ],
    ["page", async () => {
      const html = await getText(`https://jobs.lever.co/${encodeURIComponent(companyBoardId)}`);
      return html && pageName(html);
    }],
  ]);
}
