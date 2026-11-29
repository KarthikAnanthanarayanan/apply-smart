import {
  getJson,
  isRecord,
  NOT_JSON,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { firstAustralian, REMOTE_CITY } from "./normalise.js";

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
  const base = `https://${encodeURIComponent(companyBoardId)}.bamboohr.com/careers`;
  const res = await getJson(`${base}/list`);
  // A tenant that doesn't exist redirects to bamboohr.com's home page, an HTML page with status 200.
  if (!res.ok)
    return res.reason === NOT_JSON
      ? { ok: false, reason: "board not found (not JSON)" }
      : res;

  if (!isRecord(res.body) || !Array.isArray(res.body.result)) {
    return unexpectedShape("{ result: [...] }");
  }

  const jobs: AtsJob[] = res.body.result
    .filter(isRecord)
    .flatMap((job) => {
      const valid = validJob(job.id, job.jobOpeningName);
      if (!valid) return [];
      const ats = isRecord(job.atsLocation) ? job.atsLocation : {};
      const location = isRecord(job.location) ? job.location : {};
      // The structured ATS location (with country) first, then the shorter display location. null = not in Australia.
      const place = firstAustralian(
        [
          [ats.city, ats.state ?? ats.province, ats.country],
          [location.city, location.state],
        ].map((parts) => parts.map(stringOrNull).filter(Boolean).join(", ")),
        companyBoardId,
      );

      return {
        boardJobId: valid.id,
        title: valid.title,
        city:
          place && job.isRemote === true ? REMOTE_CITY : (place?.city ?? null),
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: `${base}/${encodeURIComponent(valid.id)}`,
        raw: job,
        // BambooHR's list gives no dates.
        updatedAt: ingestedAt,
      };
    });

  return { ok: true, jobs };
}
