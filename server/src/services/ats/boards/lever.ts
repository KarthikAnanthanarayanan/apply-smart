import {
  getJson,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "../shared/http.js";
import { joinAddress, placeJob } from "../shared/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(companyBoardId)}?mode=json`);
  if (!res.ok) return res;
  if (!Array.isArray(res.body)) return unexpectedShape("an array of postings");

  const jobs = records(res.body).flatMap((job): AtsJob[] => {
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
  return { ok: true, jobs };
}
