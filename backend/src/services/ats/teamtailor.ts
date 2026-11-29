import { setTimeout as sleep } from "node:timers/promises";
import {
  getJson,
  PAGE_INTERVAL_MS,
  isoDateOrNull,
  isRecord,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { firstAustralian, REMOTE_CITY } from "./normalise.js";

const MAX_PAGES = 100; // 100 jobs a page, so 10,000 jobs; stops a feed whose next_url never ends.

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
  // A JSON Feed of 100 jobs a page; next_url is there until the last page.
  const items: Record<string, unknown>[] = [];
  let next: string | null =
    `https://${encodeURIComponent(companyBoardId)}.teamtailor.com/jobs.json`;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    if (page > 0) await sleep(PAGE_INTERVAL_MS);
    const res = await getJson(next);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items)) {
      return unexpectedShape("{ items: [...] }");
    }
    items.push(...res.body.items.filter(isRecord));
    next = stringOrNull(res.body.next_url);
  }

  const jobs: AtsJob[] = items.flatMap((item) => {
      const valid = validJob(item.id, item.title);
      if (!valid) return [];
      // The schema.org JobPosting embedded in each item has the structured locations.
      const posting = isRecord(item._jobposting) ? item._jobposting : {};
      const addresses = (
        Array.isArray(posting.jobLocation)
          ? posting.jobLocation
          : [posting.jobLocation]
      )
        .filter(isRecord)
        .map((location) =>
          isRecord(location.address) ? location.address : {},
        );
      const requirements = (
        Array.isArray(posting.applicantLocationRequirements)
          ? posting.applicantLocationRequirements
          : [posting.applicantLocationRequirements]
      ).filter(isRecord);
      // null = not in Australia.
      const place = firstAustralian(
        [
          ...addresses.map((address) =>
            [
              address.addressLocality,
              address.addressRegion,
              address.addressCountry,
            ]
              .map(stringOrNull)
              .filter(Boolean)
              .join(", "),
          ),
          ...requirements.map((requirement) => stringOrNull(requirement.name)),
        ],
        companyBoardId,
      );

      return {
        boardJobId: valid.id,
        title: valid.title,
        city:
          place && posting.jobLocationType === "TELECOMMUTE"
            ? REMOTE_CITY
            : (place?.city ?? null),
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: stringOrNull(item.url),
        raw: item,
        // date_modified when the job changed, otherwise date_published, the posting date.
        updatedAt:
          isoDateOrNull(item.date_modified) ??
          isoDateOrNull(item.date_published) ??
          ingestedAt,
      };
    });

  return { ok: true, jobs };
}
