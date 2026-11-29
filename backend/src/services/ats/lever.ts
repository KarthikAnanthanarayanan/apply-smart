import {
  getJson,
  isoDateOrNull,
  isRecord,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { ELSEWHERE, parseLocation, REMOTE_CITY } from "./normalise.js";

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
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
        ? categories.allLocations
        : [];
      // job.country is a structured ISO code; the location text adds the city and state.
      // null = not in Australia.
      const found = parseLocation(
        [
          stringOrNull(categories?.location) ?? stringOrNull(allLocations[0]),
          stringOrNull(job.country),
        ]
          .filter(Boolean)
          .join(", "),
        companyBoardId,
      );
      const place = found === ELSEWHERE ? null : found;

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
        updatedAt: isoDateOrNull(job.createdAt) ?? ingestedAt,
      };
    });

  return { ok: true, jobs };
}
