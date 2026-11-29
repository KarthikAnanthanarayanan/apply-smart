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
import { firstAustralian, REMOTE_CITY } from "./normalise.js";

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
  const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(companyBoardId)}?details=true`;
  const res = await getJson(url);
  if (!res.ok) return res;

  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) {
    return unexpectedShape("{ jobs: [...] }");
  }

  // A job in several places is listed once per place, each copy with that place's city and country.
  const copiesByCode = new Map<string, { id: string; title: string; copies: Record<string, unknown>[] }>();
  for (const job of res.body.jobs.filter(isRecord)) {
    const valid = validJob(job.shortcode, job.title);
    if (!valid) continue;
    const entry = copiesByCode.get(valid.id) ?? { ...valid, copies: [] };
    entry.copies.push(job);
    copiesByCode.set(valid.id, entry);
  }

  const jobs: AtsJob[] = [...copiesByCode.values()].map(({ id, title, copies }) => {
    const job = copies[0]!;
    const locations = copies.flatMap((copy) => [
      ...(Array.isArray(copy.locations)
        ? copy.locations.filter(isRecord)
        : []
      ).filter((location) => location.hidden !== true),
      copy,
    ]);
    // Every listed location of every copy, with the copy's own city/state/country. null = not in Australia.
    const place = firstAustralian(
      locations.map((location) =>
        [location.city, location.region ?? location.state, location.country]
          .map(stringOrNull)
          .filter(Boolean)
          .join(", "),
      ),
      companyBoardId,
    );

    return {
      boardJobId: id,
      title,
      city:
        place && job.telecommuting === true
          ? REMOTE_CITY
          : (place?.city ?? null),
      state: place?.state ?? null,
      country: place?.country ?? null,
      applyUrl: stringOrNull(job.url),
      raw: job,
      // Workable gives posting dates only, no update date.
      updatedAt:
        isoDateOrNull(job.published_on) ??
        isoDateOrNull(job.created_at) ??
        ingestedAt,
    };
  });

  return { ok: true, jobs };
}
