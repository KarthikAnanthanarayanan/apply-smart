import { setTimeout as sleep } from "node:timers/promises";
import {
  getJsonRetrying,
  isRecord,
  jobDate,
  PAGE_INTERVAL_MS,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const MAX_PAGES = 100; // 100 jobs a page, so 10,000 jobs; stops a feed whose next_url never ends.

export async function fetchJobs(companyBoardId: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<FetchJobsResult> {
  // A JSON Feed of 100 jobs a page; next_url is there until the last page.
  const items: Record<string, unknown>[] = [];
  let feedTitle: unknown = null; // the feed's title is the company's name: { title: "Bluprintx", items: [...] }
  const first = `https://${encodeURIComponent(companyBoardId)}.teamtailor.com/jobs.json`;
  let next: string | null = first;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    if (page > 0) await wait(PAGE_INTERVAL_MS);
    // next_url comes from the feed, so it's only followed on the board's own host, over https.
    if (!sameOrigin(next, first)) return { ok: false, reason: `next_url leaves the board: ${next}` };
    const res = await getJsonRetrying(next);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items)) return unexpectedShape("{ items: [...] }");
    items.push(...records(res.body.items));
    if (page === 0) feedTitle = res.body.title;
    next = stringOrNull(res.body.next_url);
  }
  if (next) return { ok: false, reason: `more than ${MAX_PAGES} pages` }; // closing the jobs past them would be wrong

  const jobs = items.flatMap((item): AtsJob[] => {
    const valid = validJob(item.id, item.title);
    if (!valid) return [];
    // The schema.org JobPosting embedded in each item: its addresses, then the countries applicants must be in.
    const posting = isRecord(item._jobposting) ? item._jobposting : {};
    const addresses = records(posting.jobLocation).map((location) => (isRecord(location.address) ? location.address : {}));
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob(
          {
            locations: [
              ...addresses.map((address) => ({
                address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
              })),
              ...records(posting.applicantLocationRequirements).map((country) => ({
                address: stringOrNull(country.name),
              })),
            ],
          },
          companyBoardId,
        ),
        ...withMetadata("teamtailor", item, valid.title),
        applyUrl: stringOrNull(item.url),
        updatedAt: jobDate(item.date_modified, item.date_published),
        raw: item,
      },
    ];
  });
  // Each item's JobPosting names its hiring organisation, the feed's title is the company, and so is the careers
  // site's og:site_name.
  const hiring = items
    .map((item) =>
      isRecord(item._jobposting) && isRecord(item._jobposting.hiringOrganization) ? item._jobposting.hiringOrganization.name : null,
    )
    .find((name) => stringOrNull(name));
  return withCompanyName(jobs, [
    ["hiring organisation", stringOrNull(hiring)],
    ["board", stringOrNull(feedTitle)],
    [
      "page",
      async () => {
        const html = await getText(new URL(first).origin);
        return html && pageName(html);
      },
    ],
  ]);
}

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}
