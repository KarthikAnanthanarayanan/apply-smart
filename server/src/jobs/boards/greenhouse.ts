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
import { withCompanyName } from "./shared/names.js";
import { placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const boardUrl = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(companyBoardId)}`;
  const res = await getJson(`${boardUrl}/jobs?content=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.title);
    if (!valid) return [];
    const location = isRecord(job.location) ? stringOrNull(job.location.name) : null;
    const sharedId =
      typeof job.internal_job_id === "number" && Number.isFinite(job.internal_job_id)
        ? String(job.internal_job_id)
        : stringOrNull(job.internal_job_id);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // An office's address, then its name: { name: "Remote Australia" } has no address.
        ...placeJob(
          {
            locations: [{ text: location }],
            offices: records(job.offices).map((office) => ({
              address: stringOrNull(office.location),
              text: stringOrNull(office.name),
            })),
          },
          companyBoardId,
        ),
        // Greenhouse has no remote field, only the location's text: "Remote - Australia".
        remote: /\bremote\b/i.test(location ?? ""),
        applyUrl: stringOrNull(job.absolute_url),
        // updated_at moves when the job is edited or reposted; first_published is the original posting date.
        updatedAt: jobDate(job.updated_at, job.first_published),
        // One job posted on several of an organisation's boards ("ogilvy", "ogilvyaus") keeps this id.
        sharedId: sharedId ? `greenhouse:${sharedId}` : null,
        raw: job,
      },
    ];
  });
  // The board's info: { name: "Bellroy", content: "..." }.
  return withCompanyName(jobs, async () => {
    const info = await getJson(boardUrl);
    return info.ok && isRecord(info.body) ? stringOrNull(info.body.name) : null;
  });
}
