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
} from "./shared/http.js";
import { joinAddress, placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJson(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(companyBoardId)}`,
  );
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    // isListed is false for privately listed jobs (internal hires etc.).
    const valid = validJob(job.id, job.title, job.isListed === false);
    if (!valid) return [];
    // The primary location, then the secondary ones: each { location, address: { postalAddress } }.
    const locations = [job, ...records(job.secondaryLocations)].map((entry) => {
      const address = isRecord(entry.address) && isRecord(entry.address.postalAddress) ? entry.address.postalAddress : {};
      return {
        address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
        text: stringOrNull(entry.location),
      };
    });
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations }, companyBoardId),
        // isRemote is also true for hybrid jobs, so use workplaceType.
        remote: job.workplaceType === "Remote",
        applyUrl: stringOrNull(job.jobUrl),
        // Ashby gives only publishedAt, the posting date.
        updatedAt: jobDate(null, job.publishedAt),
        raw: job,
      },
    ];
  });
  return { ok: true, jobs };
}
