import { setTimeout as sleep } from "node:timers/promises";
import {
  isRecord,
  PAGE_INTERVAL_MS,
  postJson,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./http.js";
import { parseLocation, ELSEWHERE } from "./normalise.js";

const PAGE_SIZE = 20; // Workday rejects a larger limit with 400.
const DAY_MS = 24 * 60 * 60 * 1000;

// company_board_id is "{host}.{data centre}/{site}": "nvidia.wd5/NVIDIAExternalCareerSite" for
// https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite. The tenant in the API path is the host.
export function parseBoardId(
  companyBoardId: string,
): { host: string; dataCentre: string; site: string } | null {
  const [, host, dataCentre, site] =
    companyBoardId.match(/^([a-z0-9-]+)\.(wd\d+)\/([^/]+)$/i) ?? [];
  return host && dataCentre && site ? { host, dataCentre, site } : null;
}

type Facets = Record<string, string[]>;

export async function fetchJobs(
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
  const board = parseBoardId(companyBoardId);
  if (!board)
    return {
      ok: false,
      reason: `invalid board id "${companyBoardId}", expected "host.wd5/site"`,
    };
  const origin = `https://${board.host}.${board.dataCentre}.myworkdayjobs.com`;
  const url = `${origin}/wday/cxs/${board.host}/${board.site}/jobs`;

  const first = await fetchPage(url, {}, 0);
  if (!first.ok) return first;

  // total stops at 2,000 and many postings only say "3 Locations", so when the site has an Australian location
  // facet, fetch just the jobs under it. A site with location facets but no Australian one has no Australian jobs.
  const australia = australianFacets(first.facets);
  const hasLocationFacets = first.facets.some((facet) =>
    /location|country/i.test(String(facet.facetParameter)),
  );
  let postings = first.postings;
  if (australia) {
    const filtered = await fetchAll(url, australia);
    if (!filtered.ok) return filtered;
    postings = filtered.postings;
  } else if (hasLocationFacets) {
    postings = [];
  } else {
    const rest = await fetchAll(url, {}, first);
    if (!rest.ok) return rest;
    postings = rest.postings;
  }

  const jobs: AtsJob[] = postings.flatMap((posting) => {
      const valid = validJob(posting.externalPath, posting.title);
      if (!valid) return [];
      // locationsText is one place ("Sydney, Australia") or a count ("3 Locations"). Under the Australian facet
      // every job has a location in Australia, even when the text doesn't say which. null = not in Australia.
      const found = parseLocation(
        stringOrNull(posting.locationsText),
        board.host,
      );
      const place =
        found !== null && found !== ELSEWHERE
          ? found
          : australia
            ? { city: null, state: null, country: "Australia" as const }
            : null;

      return {
        boardJobId: valid.id,
        title: valid.title,
        city: place?.city ?? null,
        state: place?.state ?? null,
        country: place?.country ?? null,
        applyUrl: `${origin}/${board.site}${valid.id}`,
        raw: posting,
        updatedAt:
          postedOnToDate(
            stringOrNull(posting.postedOn),
            Date.parse(ingestedAt),
          ) ?? ingestedAt,
      };
    });

  return { ok: true, jobs };
}

type Page =
  | {
      ok: true;
      postings: Record<string, unknown>[];
      total: number;
      facets: Record<string, unknown>[];
    }
  | { ok: false; reason: string };

async function fetchPage(
  url: string,
  appliedFacets: Facets,
  offset: number,
): Promise<Page> {
  const res = await postJson(url, {
    limit: PAGE_SIZE,
    offset,
    searchText: "",
    appliedFacets,
  });
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobPostings)) {
    return unexpectedShape("{ jobPostings: [...] }");
  }
  return {
    ok: true,
    postings: res.body.jobPostings.filter(isRecord),
    total: typeof res.body.total === "number" ? res.body.total : 0,
    facets: Array.isArray(res.body.facets)
      ? res.body.facets.filter(isRecord)
      : [],
  };
}

// total is only right on the first page (later pages say 0), so keep it and page by offset until it's reached.
async function fetchAll(
  url: string,
  appliedFacets: Facets,
  first?: Page & { ok: true },
): Promise<
  | { ok: true; postings: Record<string, unknown>[] }
  | { ok: false; reason: string }
> {
  const start = first ?? (await fetchPage(url, appliedFacets, 0));
  if (!start.ok) return start;
  const postings = [...start.postings];
  for (let offset = PAGE_SIZE; offset < start.total; offset += PAGE_SIZE) {
    await sleep(PAGE_INTERVAL_MS);
    const page = await fetchPage(url, appliedFacets, offset);
    if (!page.ok) return page;
    if (page.postings.length === 0) break;
    postings.push(...page.postings);
  }
  return { ok: true, postings };
}

// The facet to filter by for Australian jobs: a country value "Australia", otherwise the site values that are in
// Australia ("Australia, Sydney", "Melbourne, VIC"). Facets nest: { facetParameter, values: [{ id, descriptor } | facet] }.
function australianFacets(facets: Record<string, unknown>[]): Facets | null {
  const values: { parameter: string; id: string; descriptor: string }[] = [];
  const walk = (parameter: string, list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const value of list.filter(isRecord)) {
      if (Array.isArray(value.values))
        walk(String(value.facetParameter ?? parameter), value.values);
      else if (
        typeof value.id === "string" &&
        typeof value.descriptor === "string"
      )
        values.push({ parameter, id: value.id, descriptor: value.descriptor });
    }
  };
  for (const facet of facets) walk(String(facet.facetParameter), facet.values);

  const country = values.find(
    (value) => value.descriptor.trim().toLowerCase() === "australia",
  );
  if (country) return { [country.parameter]: [country.id] };

  const sites = values.filter((value) => {
    if (!/location|country/i.test(value.parameter)) return false;
    const place = parseLocation(value.descriptor);
    return place !== null && place !== ELSEWHERE;
  });
  if (sites.length === 0) return null;
  const parameter = sites[0]!.parameter;
  return {
    [parameter]: sites
      .filter((site) => site.parameter === parameter)
      .map((site) => site.id),
  };
}

// "Posted Today" -> now, "Posted Yesterday" -> 1 day ago, "Posted 3 Days Ago" -> 3 days ago,
// "Posted 30+ Days Ago" -> 31 days ago (it's at least that old, so past the 20-day cutoff). Unknown text -> null.
export function postedOnToDate(
  text: string | null,
  now: number,
): string | null {
  if (!text) return null;
  let days: number | null = null;
  if (/\btoday\b/i.test(text)) days = 0;
  else if (/\byesterday\b/i.test(text)) days = 1;
  else {
    const [, count, plus] = text.match(/(\d+)(\+)?\s+days?\s+ago/i) ?? [];
    if (count) days = Number(count) + (plus ? 1 : 0);
  }
  return days === null ? null : new Date(now - days * DAY_MS).toISOString();
}
