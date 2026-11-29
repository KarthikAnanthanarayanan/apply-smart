import {
  getJson,
  jobDate,
  isRecord,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { joinAddress, placeJob, REMOTE_CITY } from "./normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(companyBoardId)}?mode=json`;
  const res = await getJson(url);
  if (!res.ok) return res;

  if (!Array.isArray(res.body)) return unexpectedShape("an array of postings");

  const jobs: AtsJob[] = res.body
    .filter(isRecord)
    .flatMap((job) => {
      const valid = validJob(job.id, job.text);
      if (!valid) return [];
      const categories = isRecord(job.categories) ? job.categories : null;
      const allLocations = Array.isArray(categories?.allLocations)
        ? categories.allLocations.map(stringOrNull)
        : [];
      const location = stringOrNull(categories?.location) ?? allLocations[0] ?? null;
      // job.country is the primary location's ISO code, so with the location text it's a structured address.
      // allLocations lists every location, the primary one included.
      const country = stringOrNull(job.country);
      const place = placeJob(
        {
          locations: [
            { address: country && joinAddress(location, country), text: location },
            ...allLocations.map((text) => ({ text })),
          ],
        },
        companyBoardId,
      );

      return {
        boardJobId: valid.id,
        title: valid.title,
        city:
          place && job.workplaceType === "remote"
            ? REMOTE_CITY
            : (place?.city ?? null),
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: stringOrNull(job.hostedUrl),
        raw: job,
        // Lever gives only createdAt, the posting date.
        updatedAt: jobDate(null, job.createdAt),
      };
    });

  return { ok: true, jobs };
}
