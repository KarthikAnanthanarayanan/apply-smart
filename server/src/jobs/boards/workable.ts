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
import { cleanName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJson(
    `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(companyBoardId)}?details=true`,
  );
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  // A job in several places is listed once per place, each copy with that place's city and country.
  const copiesById = new Map<string, Record<string, unknown>[]>();
  for (const job of records(res.body.jobs)) {
    const id = validJob(job.shortcode, job.title)?.id;
    if (id) copiesById.set(id, [...(copiesById.get(id) ?? []), job]);
  }

  const jobs = [...copiesById.values()].map((copies): AtsJob => {
    const job = copies[0]!;
    const valid = validJob(job.shortcode, job.title)!;
    // Every listed location of every copy, then the copy's own city/state/country.
    const locations = copies.flatMap((copy) => [
      ...records(copy.locations).filter((location) => location.hidden !== true),
      copy,
    ]);
    return {
      boardJobId: valid.id,
      title: valid.title,
      ...placeJob(
        {
          locations: locations.map((location) => ({
            address: joinAddress(location.city, location.region ?? location.state, location.country),
          })),
        },
        companyBoardId,
      ),
      remote: job.telecommuting === true,
      applyUrl: stringOrNull(job.url),
      // Workable gives posting dates only.
      updatedAt: jobDate(null, job.published_on, job.created_at),
      raw: job,
    };
  });
  // The account's name is in the same response: { name: "Acme", jobs: [...] }.
  const companyName = cleanName(res.body.name);
  return companyName ? { ok: true, jobs, companyName } : { ok: true, jobs };
}
