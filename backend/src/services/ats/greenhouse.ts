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
import { ELSEWHERE, parseLocation } from "./normalise.js";

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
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
      // The job's own location first. Only when it doesn't say ("Remote", "Multiple") do its offices count,
      // and then any Australian office does. null = not in Australia.
      const own = parseLocation(
        isRecord(job.location) ? stringOrNull(job.location.name) : null,
        companyBoardId,
      );
      const officePlaces = offices.map(
        (office) =>
          parseLocation(stringOrNull(office.location), companyBoardId) ??
          parseLocation(stringOrNull(office.name), companyBoardId),
      );
      // A bare suburb name ("Heritage Park") loses to offices that are all outside Australia ("Irvine, California").
      const overruled =
        own !== null &&
        own !== ELSEWHERE &&
        own.bareSuburb === true &&
        officePlaces.includes(ELSEWHERE) &&
        !officePlaces.some((office) => office !== null && office !== ELSEWHERE);
      const found = overruled
        ? ELSEWHERE
        : (own ?? officePlaces.find((office) => office !== null && office !== ELSEWHERE));
      const place = found === ELSEWHERE || found === undefined ? null : found;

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
        updatedAt:
          isoDateOrNull(job.updated_at) ??
          isoDateOrNull(job.first_published) ??
          ingestedAt,
      };
    });

  return { ok: true, jobs };
}
