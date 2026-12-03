import {
  getJsonRetrying,
  getTextRetrying,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  webUrlOrNull,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { jobPostings } from "./shared/jsonLd.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const boardUrl = (companyBoardId: string) => `https://${encodeURIComponent(companyBoardId)}.breezy.hr`;

// A company without a board answers 403 or 404 (or redirects to Breezy's site, which isn't JSON): never rate limiting.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJsonRetrying(`${boardUrl(companyBoardId)}/json`);
  if (!res.ok) {
    if (res.status === 403 || res.status === 404) return { ok: false, reason: `board not found (${res.status})`, status: res.status };
    return res.reason.startsWith("response wasn't JSON") ? { ok: false, reason: "board not found (not JSON)" } : res;
  }
  if (!Array.isArray(res.body)) return unexpectedShape("[...]");

  let boardName: string | null = null;
  const jobs = records(res.body).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.name);
    if (!valid) return [];
    const company = isRecord(job.company) ? job.company : {};
    boardName ??= stringOrNull(company.name);
    const places = records(job.locations).length > 0 ? records(job.locations) : records(job.location);
    const locations = places.map((place) => ({
      address: joinAddress(
        place.city,
        isRecord(place.state) ? place.state.name : null,
        isRecord(place.country) ? place.country.name : null,
      ),
      text: stringOrNull(place.name),
    }));
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations }, companyBoardId),
        ...withMetadata("breezy", job, valid.title),
        applyUrl: webUrlOrNull(job.url),
        updatedAt: jobDate(null, job.published_date),
        raw: job,
      },
    ];
  });
  return withCompanyName(jobs, [
    ["board", boardName],
    [
      "page",
      async () => {
        const html = await getText(boardUrl(companyBoardId));
        return html && pageName(html);
      },
    ],
  ]);
}

// The list has no descriptions; each job's page has its JobPosting, with the description.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await getTextRetrying(`${boardUrl(companyBoardId)}/p/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  const posting = jobPostings(res.text)[0];
  return { ok: true, description: posting ? stringOrNull(posting.description) : null };
}
