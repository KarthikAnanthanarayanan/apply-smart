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
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(companyBoardId)}`;
  const res = await getJson(url);
  if (!res.ok) return res;

  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) {
    return unexpectedShape("{ jobs: [...] }");
  }

  const jobs: AtsJob[] = res.body.jobs
    .filter(isRecord)
    .flatMap((job) => {
      // isListed is false for privately listed jobs (internal hires etc.).
      const valid = validJob(job.id, job.title, job.isListed === false);
      if (!valid) return [];
      // The primary location, then the secondary ones: the job is Australian if any of them is.
      const secondary = Array.isArray(job.secondaryLocations)
        ? job.secondaryLocations.filter(isRecord)
        : [];
      const place =
        [job, ...secondary]
          .map((entry) => placeOf(entry, companyBoardId))
          .find((found) => found !== null && found !== ELSEWHERE) ?? null;

      return {
        boardJobId: valid.id,
        title: valid.title,
        // isRemote is also true for hybrid jobs, so use workplaceType.
        city:
          place && job.workplaceType === "Remote"
            ? REMOTE_CITY
            : (place?.city ?? null),
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: stringOrNull(job.jobUrl),
        raw: job,
        // Ashby only gives publishedAt, the original posting date.
        updatedAt: isoDateOrNull(job.publishedAt) ?? ingestedAt,
      };
    });

  return { ok: true, jobs };
}

// Structured address first, then the free-text location: { location, address: { postalAddress } }.
function placeOf(entry: Record<string, unknown>, companyBoardId: string) {
  const address =
    isRecord(entry.address) && isRecord(entry.address.postalAddress)
      ? entry.address.postalAddress
      : null;
  return (
    parseLocation(
      [
        stringOrNull(address?.addressLocality),
        stringOrNull(address?.addressRegion),
        stringOrNull(address?.addressCountry),
      ]
        .filter(Boolean)
        .join(", "),
      companyBoardId,
    ) ?? parseLocation(stringOrNull(entry.location), companyBoardId)
  );
}
