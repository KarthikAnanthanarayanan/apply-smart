import { setTimeout as sleep } from "node:timers/promises";
import {
  isRecord,
  knownBoard,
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
import {
  acceptName,
  cleanName,
  hiringOrganization,
  jobPageOn,
  MAX_NAME_WORDS,
  metaContent,
  pageTitle,
  spelledName,
  trimPunctuation,
  withCompanyName,
  wordKey,
} from "./shared/names.js";
import { explicitlyAustralian, MAX_LISTED_PLACES, placeJob } from "../location/normalise.js";
import { settings } from "../../shared/env.js";

const PAGE_SIZE = 20; // Workday rejects a larger limit with 400.
// Workday's total stops at 2,000. Paging past it is a tenant ignoring offset or claiming more, which would otherwise page
// at one a second until the job expires.
const MAX_POSTINGS = 2_000;
const MAX_REQUISITION_TAIL = 100; // characters; requisition ids are a dozen or so

type Facets = Record<string, string[]>;
type Page = { ok: true; postings: Record<string, unknown>[]; total: number; facets: Record<string, unknown>[] };
type Failure = { ok: false; reason: string };

// company_board_id is "{host}.{data centre}/{site}": "nvidia.wd5/NVIDIAExternalCareerSite" for
// https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite. The tenant in the API path is the host.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const { host, site, origin } = board;
  const url = `${origin}/wday/cxs/${host}/${site}/jobs`;

  const first = await fetchPage(url, {}, 0);
  if (!first.ok) return first;

  // total stops at 2,000 and many postings only say "3 Locations", so when the site has an Australian location
  // facet, fetch just the jobs under it: a country value "Australia", otherwise the site values that are in Australia
  // ("Australia, Sydney", "Melbourne, VIC"). A site with location facets but no Australian one has no Australian jobs,
  // whatever its postings say ("Aldgate" is a Pret in London, not Aldgate SA). Facets nest: { facetParameter, values:
  // [{ id, descriptor } | facet] }.
  const facetValues = (parameter: string, list: unknown): { parameter: string; id: string; descriptor: string }[] =>
    records(list).flatMap((value) => {
      if (Array.isArray(value.values)) return facetValues(String(value.facetParameter ?? parameter), value.values);
      if (typeof value.id !== "string" || typeof value.descriptor !== "string") return [];
      return [{ parameter, id: value.id, descriptor: value.descriptor }];
    });
  const values = first.facets.flatMap((facet) => facetValues(String(facet.facetParameter), facet.values));
  const countryValue = values.find((value) => value.descriptor.trim().toLowerCase() === "australia");
  let facet: { facets: Facets; confirmed: boolean } | null = null;
  if (countryValue) facet = { facets: { [countryValue.parameter]: [countryValue.id] }, confirmed: true };
  // A site that lists its countries and not Australia has no Australian jobs, whatever its site names look like
  // ("0257 - Spokane East, WA" is a Petco store in Washington).
  else if (!values.some((value) => /country/i.test(value.parameter))) {
    const locations = values.filter((value) => /location|country/i.test(value.parameter));
    const isStateName = (value: { descriptor: string }) => AUSTRALIAN_STATE_NAME.test(value.descriptor.trim());
    const australian = locations.filter((value) => placeJob({ locations: [{ text: value.descriptor }] }).country !== null);
    // A site named just a state ("Victoria", "WA") counts only next to one that's clearly Australian, or next to an
    // Australian state name that is never anything else ("New South Wales"): on its own it is as likely Victoria,
    // Texas or British Columbia, or Washington.
    const clearlyAustralian =
      australian.some((value) => !isStateName(value)) ||
      (australian.length > 0 && new Set(locations.filter(isStateName).map((v) => v.descriptor.trim().toLowerCase())).size >= 2);
    const sites = clearlyAustralian ? locations.filter((value) => australian.includes(value) || isStateName(value)) : [];
    const parameter = sites[0]?.parameter;
    if (parameter) {
      facet = {
        facets: { [parameter]: sites.filter((site) => site.parameter === parameter).map((site) => site.id) },
        confirmed: australian.length * 2 >= locations.length,
      };
    }
  }
  const australia = facet?.facets ?? null;
  const hasLocationFacets = first.facets.some((facet) => /location|country/i.test(String(facet.facetParameter)));
  if (!australia && hasLocationFacets) return { ok: true, jobs: [] };

  // total is only right on the first page (later pages say 0), so keep it and page by offset until it's reached.
  const start = australia ? await fetchPage(url, australia, 0) : first;
  if (!start.ok) return start;
  const postings = [...start.postings];
  for (let offset = PAGE_SIZE; offset < Math.min(start.total, MAX_POSTINGS); offset += PAGE_SIZE) {
    await sleep(settings.boardPageIntervalMs);
    const page = await fetchPage(url, australia ?? {}, offset);
    if (!page.ok) return page;
    if (page.postings.length === 0) break;
    postings.push(...page.postings);
  }

  const stored = knownBoard.getStore();
  const jobs = postings.flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.externalPath, posting.title);
    if (!valid) return [];
    const listedPlaces = Number(/^(\d+) Locations$/i.exec(stringOrNull(posting.locationsText) ?? "")?.[1] ?? 1);
    // Without postedOn ("Posted 3 Days Ago"), which changes every night, so an unchanged job isn't saved again.
    const { postedOn: _, ...raw } = posting;
    const postedOn = stringOrNull(posting.postedOn);
    const postedPlus = postedOn?.match(/(\d+)\s*\+\s+days?\s+ago/i);
    // One requisition posted more than once on a site ends its path with the same id, plus a posting number on later
    // copies: ".../Trade-Assistant_JR-0099033" and ".../Trade-Assistant_JR-0099033-1". Only the end of the path is read:
    // the pattern backtracks quadratically, and a 100 KB path from a board took 2.4 s.
    const [, requisition] = valid.id.slice(-MAX_REQUISITION_TAIL).match(/_([A-Za-z0-9-]*\d[A-Za-z0-9-]*)$/) ?? [];
    const withoutPostingNumber = requisition?.replace(/-\d{1,2}$/, "") ?? "";
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // locationsText is one place ("Sydney, Australia") or a count ("3 Locations"). Under the Australian facet
        // every job has a location in Australia, even when the text doesn't say which.
        ...placeJob(
          {
            locations:
              listedPlaces > MAX_LISTED_PLACES
                ? [{ text: pathPlace(valid.id) }]
                : [
                    { text: stringOrNull(posting.locationsText) },
                    // The posting's path names its primary location when the text only counts them: /job/Melbourne/...
                    { text: pathPlace(valid.id) },
                    ...(australia ? [{ address: "Australia" }] : []),
                  ],
          },
          host,
        ),
        locationText: stringOrNull(posting.locationsText),
        ...withMetadata("workday", posting, valid.title, postedOn),
        applyUrl: `${origin}/${site}${valid.id}`,
        // Workday gives only the posting date, as text relative to now, which is read to the day, so a job's date is the
        // same on every night's fetch ("Posted Today", "Posted 3 Days Ago"). "30+ Days Ago" is only a bound, which moves
        // on every night: a job not stored yet is dated 31 days back (it's at least that old), and a job already stored
        // keeps its stored date (null), so it isn't saved again as changed.
        updatedAt: !postedPlus
          ? postedDaysAgo(postedOn)
          : stored?.has(valid.id)
            ? null
            : postedDaysAgo(`${Number(postedPlus[1]) + 1} days ago`),
        sharedId: requisition ? `workday:${host}:${/\d/.test(withoutPostingNumber) ? withoutPostingNumber : requisition}` : null,
        raw,
      },
    ];
  });

  // Under a facet that isn't plainly Australian, a job is checked on its detail page unless it names Australia. A job
  // the sync already stored was confirmed when it was first seen, and keeps the ad it was stored with.
  const confirmed: AtsJob[] = [];
  for (const job of jobs) {
    if (
      !facet ||
      facet.confirmed ||
      job.country === null ||
      stored?.has(job.boardJobId) ||
      explicitlyAustralian(job.locationText ?? null) ||
      explicitlyAustralian(pathPlace(job.boardJobId))
    ) {
      confirmed.push(job);
      continue;
    }
    await sleep(settings.boardPageIntervalMs);
    const detail = await fetchPostingInfo(companyBoardId, job.boardJobId);
    if (!detail.ok) {
      confirmed.push(job);
      continue;
    }
    const requisition = isRecord(detail.info.jobRequisitionLocation) ? detail.info.jobRequisitionLocation : {};
    const country = [detail.info.country, requisition.country].find(isRecord) ?? {};
    const named = country.alpha2Code !== undefined || country.descriptor !== undefined;
    if (named && country.alpha2Code !== "AU" && country.descriptor !== "Australia") continue;
    const description = stringOrNull(detail.info.jobDescription);
    confirmed.push(description ? { ...job, raw: { ...job.raw, description } } : job);
  }

  // A job page's hiring organisation, as the site's page confirms it, else the site page's words that spell the board.
  return withCompanyName(confirmed, [
    async () => {
      const jobPage = jobPageOn(confirmed, new URL(origin).hostname);
      const job = jobPage ? await request(jobPage, { text: true, once: true }) : null;
      if (jobPage) await sleep(settings.boardPageIntervalMs);
      const sitePage = await request(`${origin}/${site}`, { text: true, once: true });
      const jobHtml = job?.ok ? String(job.body) : null;
      const siteHtml = sitePage.ok ? String(sitePage.body) : null;
      const texts = siteHtml
        ? [
            metaContent(siteHtml, "og:site_name"),
            metaContent(siteHtml, "og:title"),
            pageTitle(siteHtml),
            metaContent(siteHtml, "og:description"),
          ]
        : [];
      return workdayCompanyName(jobHtml && hiringOrganization(jobHtml), texts, host, site);
    },
  ]);
}

// The company's name from a job's hiring organisation and the site page's texts. A Workday hiring organisation is the
// legal entity of that one job ("1225 Abbott Australasia Pty Ltd", "Default Company for Australia"), so only its
// longest run of words that the board confirms is taken: words the site's page uses, or that spell or abbreviate its
// host or site id ("Abbott"; "Commonwealth Bank of Australia" for "cba"). The page's own spelling of the board wins
// when it extends that ("Estia Health" over "Estia"). The site's title alone is no name: each site sets its own
// ("Careers", "Apply With Us!", "Innovative solutions that protect our world").
export function workdayCompanyName(
  hiring: string | null,
  texts: (string | null)[],
  host: string,
  site: string,
): string | null {
  const keys = boardKeys(host, site);
  // Capitalised words in the site page's texts whose initials are its host or site id: "Wolters Kluwer" for "wk",
  // "Johnson & Johnson" for "jj", "The Toro Company" for "ttc".
  let initialled: string | null = null;
  search: for (const text of texts) {
    const words = (cleanName(text) ?? "").split(" ");
    for (let start = 0; start < words.length; start++) {
      for (let end = start + 2; end <= words.length && end - start <= MAX_NAME_WORDS; end++) {
        const run = words.slice(start, end);
        const named = run.filter((word) => !/^(of|and|&)$/i.test(word));
        if (named.length < 2 || !named.every((word) => /^\p{Lu}/u.test(word))) continue;
        const initials = initialsOf(named);
        const withoutThe = named[0] === "The" ? initials.slice(1) : initials;
        if (keys.includes(initials) || keys.includes(withoutThe)) {
          initialled = trimPunctuation(run.join(" "));
          break search;
        }
      }
    }
  }
  // From a description a spelled name needs a capital: "healthcare" for the host "healthcare" is a word in "A new
  // healthcare company". A title may name a lower-case brand: "Careers at dentsu".
  const fromDescription = acceptName(nameMatchingBoard(texts.slice(3), host, site));
  const pageNames = [
    acceptName(nameMatchingBoard(texts.slice(0, 3), host, site)) ??
      (fromDescription && /\p{Lu}|\d/u.test(fromDescription) ? fromDescription : null) ??
      // A title's words that spell the start of the host: "dentsu" in "Careers at dentsu" for "dentsuaegis".
      acceptName(spelledName(texts.slice(0, 3), keys[0] ?? "", true)),
    acceptName(initialled),
  ];

  let confirmed: string | null = null;
  if (hiring) {
    // "7515-Johnson & Johnson Medical": a code joined to the first word. One digit is no code: "7-Eleven".
    const words = (cleanName(hiring) ?? "").replace(/(^|\s)(?:[A-Z]*\d{2,}[A-Z\d]*|[A-Z]+\d+[A-Z\d]*)-(?=\p{L})/gu, "$1").split(" ");
    const page = texts.flatMap((text) => (cleanName(text) ?? "").split(" ").map(casedKey)).filter(Boolean);
    // Only a run from the organisation's first naming word can be confirmed by the page alone: "Logistics" is on
    // Maersk's page, but "Maersk Logistics Australia" names Maersk. A naming word is not a place, legal or joining word,
    // nor a code ("1225", "AU002", "SDA", "PCI").
    const firstNamed = words.findIndex((word) => {
      const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      return wordKey(word) !== "" && !GENERIC_WORDS.has(wordKey(word)) && !/\d/.test(bare) && !/^\p{Lu}{1,4}$/u.test(bare);
    });
    const lastStart = firstNamed === -1 ? words.length : firstNamed;
    let best: string[] = [];
    for (let start = 0; start < words.length; start++) {
      for (let end = start + 1; end <= words.length && end - start <= MAX_NAME_WORDS; end++) {
        const run = words.slice(start, end);
        if (run.length <= best.length || !run.some((word) => !GENERIC_WORDS.has(wordKey(word)) && wordKey(word) !== "")) continue;
        const runKey = run.map(wordKey).join("");
        const initials = run
          .filter((word) => !/^(of|and|&|the)$/i.test(word))
          .map((word) => wordKey(word)[0] ?? "")
          .join("");
        const edgesNamed = !GENERIC_WORDS.has(wordKey(run[0]!)) && !GENERIC_WORDS.has(wordKey(run.at(-1)!));
        // On the page as it's written there, capitals and all ("protect" in a slogan is no "Protect"), and not only inside
        // a longer capitalised phrase: "Estate" in "Commercial Real Estate".
        const cased = run.map(casedKey).filter(Boolean);
        const onPage =
          start <= lastStart &&
          edgesNamed &&
          page.some(
            (_, at) =>
              at + cased.length <= page.length &&
              cased.every((key, i) => page[at + i] === key) &&
              (!page[at - 1] || !page[at - 1]!.startsWith("U") || OPENERS.has(page[at - 1]!)),
          );
        // Or the run and a key start alike: "Citigroup" for "citi", "WME" for "wmeimg". What a legal entity adds to a
        // brand in one word isn't a difference: "SOTIAUS" for "soti".
        const startsAlike =
          edgesNamed &&
          keys.some((key) => {
            const rest = runKey.slice(key.length);
            const suffixOnly = rest.replace(SITE_SUFFIX, "") === "" || /^(australia|australasia|asia|pacific|nz|anz)+$/.test(rest);
            return (
              (run.length === 1 && key.length >= 4 && runKey.startsWith(key) && !suffixOnly) ||
              (runKey.length >= 3 && key.startsWith(runKey))
            );
          });
        if (onPage || keys.includes(runKey) || keys.includes(initials) || startsAlike) best = run;
      }
    }
    if (best.length > 0) {
      // A name in capitals as the site's page writes it, when it does: "CARLYLE" -> "Carlyle".
      const name = trimPunctuation(best.join(" "));
      const inPageCase =
        /\p{Ll}/u.test(name) || name.length <= 4
          ? name
          : (texts
              .map((text) => {
                const clean = cleanName(text) ?? "";
                const at = clean.toLowerCase().indexOf(name.toLowerCase());
                return at === -1 ? "" : clean.slice(at, at + name.length);
              })
              .find((found) => /\p{Ll}/u.test(found)) ?? name);
      confirmed = acceptName(inPageCase);
    }
  }
  if (!confirmed) return pageNames[0] ?? pageNames[1] ?? null;
  // A fuller name on the page that contains the confirmed one ("Estia Health" over "Estia", "The Toro Company" over
  // "Toro") or that it abbreviates ("Morgan Stanley" for "MS").
  const fuller = pageNames.find(
    (name) =>
      name &&
      name.length > confirmed.length &&
      (name.toLowerCase().includes(confirmed.toLowerCase()) || initialsOf(name.split(" ")) === wordKey(confirmed)),
  );
  return fuller ?? confirmed;
}

// "Royal Bank of Canada" -> "rbc"; a word in capitals gives all its letters: "VF Corporation" -> "vfc".
function initialsOf(words: string[]): string {
  return words
    .filter((word) => !/^(of|and|&)$/i.test(word))
    .map((word) => (/^\p{Lu}{2,4}$/u.test(word) ? wordKey(word) : (wordKey(word)[0] ?? "")))
    .join("");
}

// Words that don't name a company on their own: places, legal forms and joining words.
const GENERIC_WORDS = new Set(
  (
    "australia australasia asia pacific asiapacific apac anz aus au nz new zealand singapore branch " +
    "company group holdings services service pty ltd limited inc the of and for international global management " +
    "operations legal entity default store stores retail trading"
  ).split(" "),
);

// Words that start a sentence or a call to action, so a capital after them begins a name: "At Bank of America".
const OPENERS = new Set("at the we join welcome with in about our why for by from as whether".split(" ").map((word) => `U${word}`));

// wordKey, marked by whether the word starts with a capital: "Fair" and "fair" differ.
function casedKey(word: string): string {
  const key = wordKey(word);
  if (key === "" || key === "and") return key;
  const first = word.replace(/^[^\p{L}\p{N}]+/u, "")[0] ?? "";
  return (/\p{Lu}/u.test(first) ? "U" : "l") + key;
}

// The host, and the site id without its site words, as wordKeys: ["estiahealth", "estiahealth"].
function boardKeys(host: string, site: string): string[] {
  const siteKey = site
    .split(/[_\-\s]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
    .filter((word) => !SITE_WORDS.test(word))
    .map(wordKey)
    .join("");
  return [...new Set([withoutSiteWords(wordKey(host)), withoutSiteWords(siteKey)])].filter((key) => key.length >= 2);
}

// Words a site id adds to the company's name: "Estia_Health_Careers", "Parexel_External_Careers", "REC_RTX_Ext_Gateway",
// "BDOEarlyCareers".
const SITE_WORD_LIST =
  "careers career external ext jobs job site portal global en us recruiting opportunities search page at apac anz aus au " +
  "rec gateway early campus graduate graduates lateral experienced professionals private";
const SITE_WORDS = new RegExp(`^(${SITE_WORD_LIST.replaceAll(" ", "|")})$`, "i");
// Those run onto the end of an id ("isscareers", "UMGAPAC", "alsglobal", "RBCGLOBAL1", "bpinternational", "bdoau"), with
// any number. Short words like "us" and "en" end too many real names ("nexus", "siemen") to strip.
const SITE_SUFFIX =
  /(careers?|external|ext|jobs?|site|portal|global|apac|anz|aus?|rec|gateway|early|campus|graduates?|lateral|experienced|professionals|private|international|\d)+$/;

function withoutSiteWords(key: string): string {
  const stripped = key.replace(SITE_SUFFIX, "");
  return stripped.length >= 2 ? stripped : key;
}

// The words in the site's title or description that spell its host or site id ("Shell Energy" for "shellenergy",
// "Estia Health" for "Estia_Health_Careers"), else null. Workday has no site title of its own: its page's og:title is
// whatever the site set ("Careers", "Jobs Portal"), and a job's hiring organisation is a legal entity
// ("1152 Abt Labs Singapore Private Ltd"), so only words that match the board's id are taken as its name.
export function nameMatchingBoard(texts: (string | null)[], host: string, site: string): string | null {
  const hostKey = wordKey(host);
  const siteKey = boardKeys(host, site).at(-1) ?? "";
  // The site's name when it adds to the host's ("Kraft Heinz" for "KraftHeinz_Careers" on the host "heinz"), else the
  // host's: a site named otherwise is often a slogan or a team ("bettertogether", "Job_On_Campus").
  const fuller = siteKey !== hostKey && siteKey.includes(hostKey) ? spelledKey(texts, siteKey) : null;
  return fuller ?? spelledKey(texts, hostKey) ?? spelledKey(texts, siteKey);
}

// The words in texts that spell key; a two-letter key only in capitals: "WW Careers" for "ww".
function spelledKey(texts: (string | null)[], key: string): string | null {
  const name = key.length >= 2 ? spelledName(texts, key) : null;
  return name && (key.length >= 3 || name === name.toUpperCase()) ? name : null;
}

// The listing has no descriptions; each job's detail is at the same path as its posting under /wday/cxs.
export async function fetchDescription(companyBoardId: string, externalPath: string): Promise<FetchDescriptionResult> {
  const detail = await fetchPostingInfo(companyBoardId, externalPath);
  if (!detail.ok) return detail;
  return { ok: true, description: stringOrNull(detail.info.jobDescription) };
}

async function fetchPostingInfo(
  companyBoardId: string,
  externalPath: string,
): Promise<{ ok: true; info: Record<string, unknown> } | { ok: false; reason: string; status?: number }> {
  const board = parseBoardId(companyBoardId);
  if (!board.ok) return board;
  const res = await request(`${board.origin}/wday/cxs/${board.host}/${board.site}${externalPath}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body) || !isRecord(res.body.jobPostingInfo)) return unexpectedShape("{ jobPostingInfo: {...} }");
  return { ok: true, info: res.body.jobPostingInfo };
}

function parseBoardId(companyBoardId: string): { ok: true; host: string; site: string; origin: string } | Failure {
  const [, host, dataCentre, site] = companyBoardId.match(/^([a-z0-9-]+)\.(wd\d+)\/([\w-]+)$/i) ?? [];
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

async function fetchPage(url: string, appliedFacets: Facets, offset: number): Promise<Page | Failure> {
  // A busy host on page 30 would otherwise lose the whole board for the night.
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

const AUSTRALIAN_STATE_NAME =
  /^(victoria|queensland|tasmania|new south wales|western australia|south australia|northern territory|australian capital territory|vic|qld|tas|nsw|wa|sa|nt|act)$/i;
