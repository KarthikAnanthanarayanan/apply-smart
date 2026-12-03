import { setTimeout as sleep } from "node:timers/promises";
import {
  getJson,
  getJsonRetrying,
  isRecord,
  jobDate,
  NOT_JSON,
  PAGE_INTERVAL_MS,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const careersUrl = (companyBoardId: string) => `https://${encodeURIComponent(companyBoardId)}.bamboohr.com/careers`;

export async function fetchJobs(companyBoardId: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<FetchJobsResult> {
  const base = careersUrl(companyBoardId);
  const res = await getJsonRetrying(`${base}/list`);
  // A tenant that doesn't exist redirects to bamboohr.com's home page, an HTML page with status 200.
  if (!res.ok) return res.reason === NOT_JSON ? { ok: false, reason: "board not found (not JSON)" } : res;
  if (!isRecord(res.body) || !Array.isArray(res.body.result)) return unexpectedShape("{ result: [...] }");

  const jobs: AtsJob[] = [];
  for (const job of records(res.body.result)) {
    const valid = validJob(job.id, job.jobOpeningName);
    if (!valid) continue;
    // The structured ATS location (with country), and the shorter display location of the same place.
    const ats = isRecord(job.atsLocation) ? job.atsLocation : {};
    const location = isRecord(job.location) ? job.location : {};
    let raw = job;
    let detailAddress: string | null = null;
    if (!stringOrNull(ats.country) && !stringOrNull(location.state) && stringOrNull(location.city)) {
      await wait(PAGE_INTERVAL_MS);
      const detail = await fetchOpening(companyBoardId, valid.id);
      if (detail.ok) {
        const place = isRecord(detail.opening.location) ? detail.opening.location : {};
        detailAddress = joinAddress(place.city, place.state, place.postalCode, place.addressCountry);
        const description = stringOrNull(detail.opening.description);
        if (description) raw = { ...job, description };
      }
    }
    jobs.push({
      boardJobId: valid.id,
      title: valid.title,
      ...placeJob(
        {
          locations: [
            {
              address: detailAddress ?? joinAddress(ats.city, stringOrNull(ats.state) ?? ats.province, ats.country),
              text: detailAddress ? null : joinAddress(location.city, location.state),
            },
          ],
        },
        companyBoardId,
      ),
      ...withMetadata("bamboohr", raw, valid.title),
      applyUrl: `${base}/${encodeURIComponent(valid.id)}`,
      // BambooHR's list gives no dates.
      updatedAt: jobDate(null),
      raw,
    });
  }
  // BambooHR's job pages have no JSON-LD. The careers company info ({ result: { name: "Hapana" } }), then the careers
  // page's og:site_name.
  return withCompanyName(jobs, [
    [
      "board",
      async () => {
        const info = await getJson(`${base}/company-info`);
        return info.ok && isRecord(info.body) && isRecord(info.body.result) ? stringOrNull(info.body.result.name) : null;
      },
    ],
    [
      "page",
      async () => {
        const html = await getText(base);
        return html && pageName(html);
      },
    ],
  ]);
}

// The list has no descriptions; each job's is in its detail.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const detail = await fetchOpening(companyBoardId, id);
  if (!detail.ok) return detail;
  return { ok: true, description: stringOrNull(detail.opening.description) };
}

async function fetchOpening(
  companyBoardId: string,
  id: string,
): Promise<{ ok: true; opening: Record<string, unknown> } | { ok: false; reason: string; status?: number }> {
  const res = await getJsonRetrying(`${careersUrl(companyBoardId)}/${encodeURIComponent(id)}/detail`);
  if (!res.ok) {
    if (res.status === 404) return { ok: false, reason: "job not found (404)", status: 404 };
    // A job that's gone redirects to an HTML page, as a missing tenant does.
    return res.reason === NOT_JSON ? { ok: false, reason: "job not found (not JSON)" } : res;
  }
  const opening = isRecord(res.body) && isRecord(res.body.result) ? res.body.result.jobOpening : null;
  if (!isRecord(opening)) return unexpectedShape("{ result: { jobOpening: {...} } }");
  return { ok: true, opening };
}
