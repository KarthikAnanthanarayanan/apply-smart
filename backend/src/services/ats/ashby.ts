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
import { joinAddress, placeJob, REMOTE_CITY, type LocationCandidate } from "./normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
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
      // The primary location, then the secondary ones.
      const secondary = Array.isArray(job.secondaryLocations)
        ? job.secondaryLocations.filter(isRecord)
        : [];
      const place = placeJob({ locations: [job, ...secondary].map(candidateOf) }, companyBoardId);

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
        updatedAt: jobDate(null, job.publishedAt),
      };
    });

  return { ok: true, jobs };
}

// { location, address: { postalAddress } }: the structured address and the free-text location.
function candidateOf(entry: Record<string, unknown>): LocationCandidate {
  const address =
    isRecord(entry.address) && isRecord(entry.address.postalAddress)
      ? entry.address.postalAddress
      : {};
  return {
    address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
    text: stringOrNull(entry.location),
  };
}
