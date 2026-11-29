import {
  getJson,
  isRecord,
  NOT_JSON,
  records,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { joinAddress, placeJob } from "./normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const base = `https://${encodeURIComponent(companyBoardId)}.bamboohr.com/careers`;
  const res = await getJson(`${base}/list`);
  // A tenant that doesn't exist redirects to bamboohr.com's home page, an HTML page with status 200.
  if (!res.ok) return res.reason === NOT_JSON ? { ok: false, reason: "board not found (not JSON)" } : res;
  if (!isRecord(res.body) || !Array.isArray(res.body.result)) return unexpectedShape("{ result: [...] }");

  const jobs = records(res.body.result).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.jobOpeningName);
    if (!valid) return [];
    // The structured ATS location (with country), and the shorter display location of the same place.
    const ats = isRecord(job.atsLocation) ? job.atsLocation : {};
    const location = isRecord(job.location) ? job.location : {};
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob(
          {
            locations: [
              {
                address: joinAddress(ats.city, ats.state ?? ats.province, ats.country),
                text: joinAddress(location.city, location.state),
              },
            ],
          },
          companyBoardId,
        ),
        remote: job.isRemote === true,
        applyUrl: `${base}/${encodeURIComponent(valid.id)}`,
        // BambooHR's list gives no dates.
        updatedAt: null,
        raw: job,
      },
    ];
  });
  return { ok: true, jobs };
}
