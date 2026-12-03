import {
  getJsonRetrying,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  webUrlOrNull,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const boardUrl = (companyBoardId: string) => `https://${encodeURIComponent(companyBoardId)}.recruitee.com`;

// A company that isn't a customer is a 404; one with no open jobs is { offers: [] }.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJsonRetrying(`${boardUrl(companyBoardId)}/api/offers/`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.offers)) return unexpectedShape("{ offers: [...] }");

  let boardName: string | null = null;
  const jobs = records(res.body.offers).flatMap((offer): AtsJob[] => {
    const valid = validJob(offer.id, offer.title, offer.status !== undefined && offer.status !== "published");
    if (!valid) return [];
    boardName ??= stringOrNull(offer.company_name);
    const offices = records(offer.locations).map((place) => ({
      address: joinAddress(place.city, place.state, place.postal_code, place.country),
    }));
    const locations =
      offices.length > 0
        ? offices
        : [{ address: joinAddress(offer.city, offer.state_name, offer.postal_code, offer.country), text: stringOrNull(offer.location) }];
    // The ad is in two parts: what the role is, then what it asks for.
    const description = [stringOrNull(offer.description), stringOrNull(offer.requirements)].filter(Boolean).join("\n");
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations }, companyBoardId),
        ...withMetadata("recruitee", offer, valid.title),
        applyUrl: webUrlOrNull(offer.careers_url),
        updatedAt: jobDate(offer.updated_at, offer.published_at, offer.created_at),
        raw: { ...offer, description },
      },
    ];
  });
  return withCompanyName(jobs, [
    ["board", boardName],
    [
      "page",
      async () => {
        const html = await getText(boardUrl(companyBoardId));
        return html && pageName(html);
      },
    ],
  ]);
}
