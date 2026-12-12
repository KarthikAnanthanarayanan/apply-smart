import { waitForBoardSlot } from "./shared/boardTurn.js";
import {
  isRecord,
  records,
  request,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { postedDaysAgo, withMetadata } from "../metadata.js";
import { nameOnPage, pageName, withCompanyName } from "./shared/names.js";
import { explicitlyAustralian, placeJob } from "../location/normalise.js";

const PAGE_SIZE = 20; // Workday rejects a larger limit with 400.
const MAX_POSTINGS = 2_000; // Workday's total stops here

type Facets = Record<string, string[]>; // filter: value to match (e.g. location: AUS)
type Page = { ok: true; postings: Record<string, unknown>[]; total: number; facets: Record<string, unknown>[] };
type Failure = { ok: false; reason: string };

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const { host, site, origin } = board;
  const url = `${origin}/wday/cxs/${host}/${site}/jobs`;

  const first = await fetchPage(url, {}, 0); // its facets say which location values are Australian so we must fetch it first
  if (!first.ok) return first;

  const locations = first.facets
    .flatMap((facet) => facetValues(String(facet.facetParameter), facet.values))
    .filter((value) => /location|country/i.test(value.parameter));
  const australian = locations.filter((value) => explicitlyAustralian(value.descriptor));
  const parameter = australian[0]?.parameter;
  const australia: Facets | null = parameter
    ? { [parameter]: australian.filter((value) => value.parameter === parameter).map((value) => value.id) }
    : null;
  if (!australia && locations.length > 0) return { ok: true, jobs: [] };

  // total is only right on the first page (later pages say 0), so keep it and page by offset until it's reached.
  const start = australia ? await fetchPage(url, australia, 0) : first;
  if (!start.ok) return start;
  const postings = [...start.postings];
  for (let offset = PAGE_SIZE; offset < Math.min(start.total, MAX_POSTINGS); offset += PAGE_SIZE) {
    await waitForBoardSlot("workday");
    const page = await fetchPage(url, australia ?? {}, offset);
    if (!page.ok) return page;
    if (page.postings.length === 0) break;
    postings.push(...page.postings);
  }

  const jobs = postings.flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.externalPath, posting.title);
    if (!valid) return [];
    // Without postedOn ("Posted 3 Days Ago"), which changes every night, so an unchanged job isn't saved again.
    const { postedOn: _, ...raw } = posting;
    const postedOn = stringOrNull(posting.postedOn);
    const postedPlus = postedOn?.match(/(\d+)\s*\+\s+days?\s+ago/i);
    const locationText = stringOrNull(posting.locationsText);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // locationsText is one place ("Sydney, Australia") or a count ("3 Locations"), when the path names the primary
        // one (/job/Melbourne/...). Under the Australian facet every job is in Australia.
        ...placeJob({
          locations: [
            { text: locationText }, // "Sydney, Australia", or only a count: "3 Locations"
            { text: pathPlace(valid.id) }, // "/job/Sydney-NSW-Australia/..." -> "Sydney NSW Australia"
            { address: australia ? "Australia" : null }, // every job under the Australian facet is in Australia
          ],
        }),
        locationText,
        ...withMetadata("workday", posting, valid.title, postedOn),
        applyUrl: `${origin}/${site}${valid.id}`,
        // "30+ Days Ago" is only a bound that moves every night: a new job is dated 31 days back, a stored one keeps its
        // date (null) so it isn't saved again as changed.
        updatedAt: !postedPlus
          ? postedDaysAgo(postedOn)
          : knownIds?.has(valid.id)
            ? null
            : postedDaysAgo(`${Number(postedPlus[1]) + 1} days ago`),
        raw,
      },
    ];
  });

  return withCompanyName("workday", jobs, [nameOnPage(`${origin}/${site}`, pageName)], knownIds);
}

// Facets nest: { facetParameter, values: [{ id, descriptor } | facet] }.
function facetValues(parameter: string, list: unknown): { parameter: string; id: string; descriptor: string }[] {
  return records(list).flatMap((value) => {
    if (Array.isArray(value.values)) return facetValues(String(value.facetParameter ?? parameter), value.values);
    if (typeof value.id !== "string" || typeof value.descriptor !== "string") return [];
    return [{ parameter, id: value.id, descriptor: value.descriptor }];
  });
}

// The listing has no descriptions; each job's detail is at the same path as its posting under /wday/cxs.
export async function fetchDescription(companyBoardId: string, externalPath: string): Promise<FetchDescriptionResult> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const res = await request(`${board.origin}/wday/cxs/${board.host}/${board.site}${externalPath}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body) || !isRecord(res.body.jobPostingInfo)) return unexpectedShape("{ jobPostingInfo: {...} }");
  return { ok: true, description: stringOrNull(res.body.jobPostingInfo.jobDescription) };
}

// returns URL details
function parseBoardId(companyBoardId: string): { ok: true; host: string; site: string; origin: string } | Failure {
  const [, host, dataCentre, site] = companyBoardId.match(/^([a-z0-9-]+)\.(wd\d+)\/([\w-]+)$/i) ?? []; // ["canva.wd3/careers", "canva", "wd3", "careers"]
  if (!host || !dataCentre || !site) {
    return { ok: false, reason: `invalid board id "${companyBoardId}", expected "host.wd5/site"` };
  }
  return { ok: true, host, site, origin: `https://${host}.${dataCentre}.myworkdayjobs.com` };
}

// "/job/Sydney-NSW-Australia/Nurse_JR1" -> "Sydney NSW Australia".
export function pathPlace(externalPath: string): string | null {
  const [, segment] = externalPath.match(/^\/job\/([^/]+)\//) ?? [];
  if (!segment) return null;
  const parts = segment
    .split("---")
    .map((part) => part.replace(/-+/g, " ").trim())
    .filter(Boolean);
  return parts.join(" - ") || null;
}

// HTTP wrapper
async function fetchPage(url: string, appliedFacets: Facets, offset: number): Promise<Page | Failure> {
  const res = await request(url, { post: { limit: PAGE_SIZE, offset, searchText: "", appliedFacets } });
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobPostings)) return unexpectedShape("{ jobPostings: [...] }");
  return {
    ok: true,
    postings: records(res.body.jobPostings),
    total: typeof res.body.total === "number" ? res.body.total : 0,
    facets: records(res.body.facets),
  };
}
