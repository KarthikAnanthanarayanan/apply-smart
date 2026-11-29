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
import { placeJob } from "./normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(companyBoardId)}/jobs?content=true`;
  const res = await getJson(url);
  if (!res.ok) return res;

  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) {
    return unexpectedShape("{ jobs: [...] }");
  }

  const jobs: AtsJob[] = res.body.jobs
    .filter(isRecord)
    .flatMap((job) => {
      const valid = validJob(job.id, job.title);
      if (!valid) return [];
      const offices = Array.isArray(job.offices) ? job.offices.filter(isRecord) : [];
      // An office's address first, then its name: { name: "Remote Australia" } has no address.
      const place = placeJob(
        {
          locations: [{ text: isRecord(job.location) ? stringOrNull(job.location.name) : null }],
          offices: offices.map((office) => ({
            address: stringOrNull(office.location),
            text: stringOrNull(office.name),
          })),
        },
        companyBoardId,
      );

      return {
        boardJobId: valid.id,
        // One Greenhouse job posted on several of an organisation's boards ("ogilvy", "ogilvyaus") keeps this id.
        sharedId:
          typeof job.internal_job_id === "number" || typeof job.internal_job_id === "string"
            ? `greenhouse:${job.internal_job_id}`
            : null,
        title: valid.title,
        city: place?.city ?? null,
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: stringOrNull(job.absolute_url),
        raw: job,
        // first_published is the original posting date; updated_at moves when the job is edited or reposted.
        updatedAt: jobDate(job.updated_at, job.first_published),
      };
    });

  return { ok: true, jobs };
}
