import { setTimeout as sleep } from "node:timers/promises";
import {
  getJsonRetrying,
  isRecord,
  jobDate,
  PAGE_INTERVAL_MS,
  postJsonRetrying,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { cleanName, getText, metaContent, pageTitle, withCompanyName } from "./shared/names.js";
import { placeJob } from "../location/normalise.js";
import { DAY_MS } from "../../shared/time.js";

const PAGE_SIZE = 20; // Workday rejects a larger limit with 400.
// Workday's total stops at 2,000. Paging past it is a tenant ignoring offset or claiming more, which would otherwise page
// at one a second until the job expires.
const MAX_POSTINGS = 2_000;

type Facets = Record<string, string[]>;
type Page = { ok: true; postings: Record<string, unknown>[]; total: number; facets: Record<string, unknown>[] };
type Failure = { ok: false; reason: string };

// company_board_id is "{host}.{data centre}/{site}": "nvidia.wd5/NVIDIAExternalCareerSite" for
// https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite. The tenant in the API path is the host.
// wait is the pause between pages, replaceable in tests.
export async function fetchJobs(
  companyBoardId: string,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<FetchJobsResult> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const { host, site, origin } = board;
  const url = `${origin}/wday/cxs/${host}/${site}/jobs`;

  const first = await fetchPage(url, {}, 0);
  if (!first.ok) return first;

  // total stops at 2,000 and many postings only say "3 Locations", so when the site has an Australian location
  // facet, fetch just the jobs under it. A site with location facets but no Australian one has no Australian jobs,
  // whatever its postings say ("Aldgate" is a Pret in London, not Aldgate SA).
  const australia = australianFacets(first.facets);
  const hasLocationFacets = first.facets.some((facet) => /location|country/i.test(String(facet.facetParameter)));
  if (!australia && hasLocationFacets) return { ok: true, jobs: [] };
  const all = await fetchAll(url, australia ?? {}, wait, australia ? undefined : first);
  if (!all.ok) return all;

  const jobs = all.postings.flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.externalPath, posting.title);
    if (!valid) return [];
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // locationsText is one place ("Sydney, Australia") or a count ("3 Locations"). Under the Australian facet
        // every job has a location in Australia, even when the text doesn't say which.
        ...placeJob(
          {
            locations: [
              { text: stringOrNull(posting.locationsText) },
              // The posting's path names its primary location when the text only counts them: /job/Melbourne/...
              { text: pathPlace(valid.id) },
              ...(australia ? [{ address: "Australia" }] : []),
            ],
          },
          host,
        ),
        locationText: stringOrNull(posting.locationsText),
        remote: /remote/i.test(stringOrNull(posting.remoteType) ?? ""),
        applyUrl: `${origin}/${site}${valid.id}`,
        // Workday gives only the posting date, as text relative to now.
        updatedAt: jobDate(null, postedOnToDate(stringOrNull(posting.postedOn), Date.now())),
        sharedId: requisitionId(host, valid.id),
        // Without postedOn ("Posted 3 Days Ago"), which changes every night, so an unchanged job isn't saved again.
        raw: withoutPostedOn(posting),
      },
    ];
  });
  return withCompanyName(jobs, async () => {
    const html = await getText(`${origin}/${site}`);
    if (!html) return null;
    return nameMatchingBoard(
      [metaContent(html, "og:title"), pageTitle(html), metaContent(html, "og:description")],
      host,
      site,
    );
  });
}

// Words a site id adds to the company's name: "Estia_Health_Careers", "Parexel_External_Careers".
const SITE_WORDS = /^(careers?|external|ext|jobs?|site|portal|global|en|us|recruiting|opportunities|search|page|at|apac|anz|aus?)$/i;
const MAX_NAME_WORDS = 6;

// The words in the site's title or description that spell its host or site id ("Shell Energy" for "shellenergy",
// "Estia Health" for "Estia_Health_Careers"), else null. Workday has no site title of its own: its page's og:title is
// whatever the site set ("Careers", "Jobs Portal"), and a job's hiring organisation is a legal entity
// ("1152 Abt Labs Singapore Private Ltd"), so only words that match the board's id are taken as its name.
export function nameMatchingBoard(texts: (string | null)[], host: string, site: string): string | null {
  const siteKey = site
    .split(/[_\-\s]+|(?<=[a-z])(?=[A-Z])/)
    .filter((word) => !SITE_WORDS.test(word))
    .map(wordKey)
    .join("");
  const hostKey = wordKey(host);
  const find = (key: string) => (key.length >= 3 ? findSpelled(texts, key) : null);
  // The site's name when it adds to the host's ("Kraft Heinz" for "KraftHeinz_Careers" on the host "heinz"), else the
  // host's: a site named otherwise is often a slogan or a team ("bettertogether", "Job_On_Campus").
  const fuller = siteKey !== hostKey && siteKey.includes(hostKey) ? find(siteKey) : null;
  return fuller ?? find(hostKey) ?? find(siteKey);
}

// The first run of words in texts that spells key, or null.
function findSpelled(texts: (string | null)[], key: string): string | null {
  for (const text of texts) {
    const words = (cleanName(text) ?? "").split(" ");
    for (let start = 0; start < words.length; start++) {
      if (wordKey(words[start]!) === "") continue;
      let spelled = "";
      for (let end = start; end < words.length && end < start + MAX_NAME_WORDS; end++) {
        spelled += wordKey(words[end]!);
        if (spelled === key) return trimPunctuation(words.slice(start, end + 1).join(" "));
        if (!key.startsWith(spelled)) break;
      }
    }
  }
  return null;
}

// "Abbott's" -> "abbott", "Shell-Energy" -> "shellenergy".
function wordKey(word: string): string {
  return word.replace(/['’]s$/i, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// "Welcome to Simpro!" matched "Simpro!", and "Abbott's" is "Abbott".
function trimPunctuation(name: string): string {
  return name.replace(/['’]s$/i, "").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
}

// The listing has no descriptions; each job's detail is at the same path as its posting under /wday/cxs.
export async function fetchDescription(companyBoardId: string, externalPath: string): Promise<FetchDescriptionResult> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const res = await getJsonRetrying(`${board.origin}/wday/cxs/${board.host}/${board.site}${externalPath}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body) || !isRecord(res.body.jobPostingInfo)) return unexpectedShape("{ jobPostingInfo: {...} }");
  return { ok: true, description: stringOrNull(res.body.jobPostingInfo.jobDescription) };
}

function parseBoardId(
  companyBoardId: string,
): { ok: true; host: string; site: string; origin: string } | Failure {
  const [, host, dataCentre, site] = companyBoardId.match(/^([a-z0-9-]+)\.(wd\d+)\/([\w-]+)$/i) ?? [];
  if (!host || !dataCentre || !site) {
    return { ok: false, reason: `invalid board id "${companyBoardId}", expected "host.wd5/site"` };
  }
  return { ok: true, host, site, origin: `https://${host}.${dataCentre}.myworkdayjobs.com` };
}

// "/job/Sydney-NSW-Australia/Nurse_JR1" -> "Sydney NSW Australia".
export function pathPlace(externalPath: string): string | null {
  const [, segment] = externalPath.match(/^\/job\/([^/]+)\//) ?? [];
  return segment ? segment.replace(/-+/g, " ").trim() || null : null;
}

const MAX_REQUISITION_TAIL = 100; // characters; requisition ids are a dozen or so

// One requisition posted on several of a tenant's sites ("KIONGroup", "KION_SCS") ends its path with the same id,
// plus a posting number on later copies: ".../Trade-Assistant_JR-0099033" and ".../Trade-Assistant_JR-0099033-1".
export function requisitionId(host: string, externalPath: string): string | null {
  // Only the end of the path: the pattern backtracks quadratically, and a 100 KB path from a board took 2.4 s.
  const [, id] = externalPath.slice(-MAX_REQUISITION_TAIL).match(/_([A-Za-z0-9-]*\d[A-Za-z0-9-]*)$/) ?? [];
  if (!id) return null;
  const withoutPostingNumber = id.replace(/-\d{1,2}$/, "");
  return `workday:${host}:${/\d/.test(withoutPostingNumber) ? withoutPostingNumber : id}`;
}

async function fetchPage(url: string, appliedFacets: Facets, offset: number): Promise<Page | Failure> {
  // A busy host on page 30 would otherwise lose the whole board for the night.
  const res = await postJsonRetrying(url, { limit: PAGE_SIZE, offset, searchText: "", appliedFacets });
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobPostings)) return unexpectedShape("{ jobPostings: [...] }");
  return {
    ok: true,
    postings: records(res.body.jobPostings),
    total: typeof res.body.total === "number" ? res.body.total : 0,
    facets: records(res.body.facets),
  };
}

// total is only right on the first page (later pages say 0), so keep it and page by offset until it's reached.
async function fetchAll(
  url: string,
  appliedFacets: Facets,
  wait: (ms: number) => Promise<unknown>,
  first?: Page,
): Promise<{ ok: true; postings: Record<string, unknown>[] } | Failure> {
  const start = first ?? (await fetchPage(url, appliedFacets, 0));
  if (!start.ok) return start;
  const postings = [...start.postings];
  for (let offset = PAGE_SIZE; offset < Math.min(start.total, MAX_POSTINGS); offset += PAGE_SIZE) {
    await wait(PAGE_INTERVAL_MS);
    const page = await fetchPage(url, appliedFacets, offset);
    if (!page.ok) return page;
    if (page.postings.length === 0) break;
    postings.push(...page.postings);
  }
  return { ok: true, postings };
}

const AUSTRALIAN_STATE_NAME =
  /^(victoria|queensland|tasmania|new south wales|western australia|south australia|northern territory|australian capital territory|vic|qld|tas|nsw|wa|sa|nt|act)$/i;

// The facet to filter by for Australian jobs: a country value "Australia", otherwise the site values that are in
// Australia ("Australia, Sydney", "Melbourne, VIC"). Facets nest: { facetParameter, values: [{ id, descriptor } | facet] }.
function australianFacets(facets: Record<string, unknown>[]): Facets | null {
  const values: { parameter: string; id: string; descriptor: string }[] = [];
  const walk = (parameter: string, list: unknown) => {
    for (const value of records(list)) {
      if (Array.isArray(value.values)) walk(String(value.facetParameter ?? parameter), value.values);
      else if (typeof value.id === "string" && typeof value.descriptor === "string")
        values.push({ parameter, id: value.id, descriptor: value.descriptor });
    }
  };
  for (const facet of facets) walk(String(facet.facetParameter), facet.values);

  const country = values.find((value) => value.descriptor.trim().toLowerCase() === "australia");
  if (country) return { [country.parameter]: [country.id] };
  // A site that lists its countries and not Australia has no Australian jobs, whatever its site names look like
  // ("0257 - Spokane East, WA" is a Petco store in Washington).
  if (values.some((value) => /country/i.test(value.parameter))) return null;

  const locations = values.filter((value) => /location|country/i.test(value.parameter));
  const isStateName = (value: { descriptor: string }) => AUSTRALIAN_STATE_NAME.test(value.descriptor.trim());
  const australian = locations.filter(
    (value) => placeJob({ locations: [{ text: value.descriptor }] }).country !== null,
  );
  // A site named just a state ("Victoria", "WA") counts only next to one that's clearly Australian, or next to an
  // Australian state name that is never anything else ("New South Wales"): on its own it is as likely Victoria,
  // Texas or British Columbia, or Washington.
  const clearlyAustralian =
    australian.some((value) => !isStateName(value)) ||
    (australian.length > 0 && new Set(locations.filter(isStateName).map((v) => v.descriptor.trim().toLowerCase())).size >= 2);
  const sites = clearlyAustralian
    ? locations.filter((value) => australian.includes(value) || isStateName(value))
    : [];
  if (sites.length === 0) return null;
  const parameter = sites[0]!.parameter;
  return { [parameter]: sites.filter((site) => site.parameter === parameter).map((site) => site.id) };
}

// "Posted Today" -> now, "Posted Yesterday" -> 1 day ago, "Posted 3 Days Ago" -> 3 days ago,
// "Posted 30+ Days Ago" -> 31 days ago (it's at least that old, so past the 20-day cutoff). Unknown text -> null.
function postedOnToDate(text: string | null, now: number): string | null {
  if (!text) return null;
  let days: number | null = null;
  if (/\btoday\b/i.test(text)) days = 0;
  else if (/\byesterday\b/i.test(text)) days = 1;
  else {
    const [, count, plus] = text.match(/(\d+)(\+)?\s+days?\s+ago/i) ?? [];
    if (count) days = Number(count) + (plus ? 1 : 0);
  }
  // To the day, as Workday gives it, so a job's date is the same on every night's fetch.
  return days === null ? null : new Date(Math.floor((now - days * DAY_MS) / DAY_MS) * DAY_MS).toISOString();
}

function withoutPostedOn(posting: Record<string, unknown>): Record<string, unknown> {
  const { postedOn: _, ...rest } = posting;
  return rest;
}
