import { setTimeout as sleep } from "node:timers/promises";
import { isoDateOrNull, isRecord, records, stringOrNull, validJob, type AtsJob, type FetchJobsResult } from "./shared/http.js";
import { normaliseCompanyName } from "../companyNames.js";
import { withMetadata } from "../metadata.js";
import { placeJob } from "../location/normalise.js";
import { politeGet, type PoliteOptions, type PoliteResult } from "../web/politeFetch.js";
import { numberSettings } from "../../shared/env.js";

// Prosple's GraphQL API: the open graduate jobs and internships in Australia one of its sites lists, newest first,
// PAGE_SIZE at a time, each page after the cursor the last one gave. Unfiltered, a site lists every country's roles,
// expired ones too, and stops at 10,000, so most Australian roles were never reached. The board id is the site's id
// ("6", Prosple Australia). Every request carries the client id and secret Prosple issued us and goes through the
// robots-obeying client.
export const ENDPOINT = "https://gateway.prosple.com/graphql";
// Each site's own pages, which an opportunity's detailPageURL path is on.
const SITE_ORIGINS: Record<string, string> = { "6": "https://au.prosple.com" };
// Prosple answers at most 250 fields a request: 8 roles of the fields below stay under it however they're counted.
const PAGE_SIZE = 8;
const MAX_PAGES = 1_000;
// A run that reads far fewer roles than Prosple said it has stopped early: it fails, so nothing is closed for it.
const MIN_READ_SHARE = 0.9;

const QUERY = `query Opportunities($parameters: OpportunitiesSearchInput!) {
  opportunitiesSearch(parameters: $parameters) {
    resultCount
    searchAfter
    opportunities {
      id
      title
      detailPageURL
      created
      applicationsOpenDate
      applicationsCloseDate
      expired
      workMode
      opportunityTypes { label }
      parentEmployer { title }
      geoAddresses { label locality region country }
      remoteCountries { country }
      overview { fullText }
      minSalary
      maxSalary
      hideSalary
      salary { type rate currency { label } }
    }
  }
}`;

interface Credentials {
  clientId: string;
  clientSecret: string;
}

// From the server's env: both values, or null when either is missing.
export function prospleCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | null {
  const clientId = env.PROSPLE_CLIENT_ID?.trim();
  const clientSecret = env.PROSPLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export type Post = (url: string, options: PoliteOptions) => Promise<PoliteResult>;

export interface ProspleDeps {
  post: Post;
  credentials: Credentials | null;
  pause: (ms: number) => Promise<unknown>;
  now: () => number;
}

export async function fetchJobs(
  siteId: string,
  deps: ProspleDeps = { post: politeGet, credentials: prospleCredentials(), pause: sleep, now: Date.now },
): Promise<FetchJobsResult> {
  if (!deps.credentials) {
    console.log("prosple: no credentials, skipped");
    return { ok: false, reason: "no credentials, skipped", skipped: true };
  }
  const origin = SITE_ORIGINS[siteId];
  if (!origin) return { ok: false, reason: `not a Prosple site this fetcher knows: ${siteId}` };

  const jobs: AtsJob[] = [];
  const seen = new Set<string>();
  let total: number | null = null;
  let read = 0;
  let after: string[] | null = null;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_SIZE} roles` };
    if (page > 0) await deps.pause(numberSettings.boardPageIntervalMs());
    // A page that doesn't load fails the fetch: a role on it must not be closed for it.
    const res = await search(deps, siteId, after);
    if (!res.ok) return res;
    total ??= res.resultCount;
    read += res.opportunities.length;
    for (const opportunity of res.opportunities) {
      const job = toJob(opportunity, origin, deps.now());
      if (job && !seen.has(job.boardJobId)) {
        seen.add(job.boardJobId);
        jobs.push(job);
      }
    }
    if (res.opportunities.length === 0 || !res.searchAfter || read >= total) break;
    after = res.searchAfter;
  }
  if (read < total * MIN_READ_SHARE) return { ok: false, reason: `read ${read} of the ${total} roles Prosple lists` };
  return { ok: true, jobs };
}

type Page =
  | { ok: true; resultCount: number; searchAfter: string[] | null; opportunities: Record<string, unknown>[] }
  | { ok: false; reason: string; status?: number };

async function search(deps: ProspleDeps, siteId: string, after: string[] | null): Promise<Page> {
  const parameters = {
    siteID: siteId,
    opportunityTypes: ["GRADUATE_JOB", "INTERNSHIP"],
    includeExpired: false,
    locationFilter: { location: "Australia" },
    range: after ? { limit: PAGE_SIZE, searchAfter: after } : { limit: PAGE_SIZE, offset: 0 },
    sortBy: { criteria: "NEWEST_OPPORTUNITIES", direction: "DESC" },
  };
  const res = await deps.post(ENDPOINT, {
    accept: "application/json",
    json: { query: QUERY, variables: { parameters } },
    headers: { "x-prosple-client-id": deps.credentials!.clientId, "x-prosple-client-secret": deps.credentials!.clientSecret },
  });
  if (!res.ok) {
    // Prosple answers a missing or wrong id and secret with UNAUTHENTICATED ("Invalid Client Credentials."), as an HTTP 500.
    const refused = res.status === 401 || res.status === 403 || /UNAUTHENTICATED|Invalid Client Credentials/i.test(res.errorBody ?? "");
    return { ok: false, reason: refused ? `Prosple refused our credentials (HTTP ${res.status})` : res.reason, status: res.status };
  }
  let body: unknown;
  try {
    body = JSON.parse(res.text);
  } catch {
    return { ok: false, reason: "Prosple's answer wasn't JSON" };
  }
  if (!isRecord(body)) return { ok: false, reason: "Prosple's answer has changed shape" };
  const errors = records(body.errors);
  if (errors.length > 0) return { ok: false, reason: `Prosple: ${errors.map((e) => stringOrNull(e.message) ?? "error").join("; ")}` };
  const results = isRecord(body.data) && isRecord(body.data.opportunitiesSearch) ? body.data.opportunitiesSearch : null;
  if (!results || typeof results.resultCount !== "number" || !Array.isArray(results.opportunities))
    return { ok: false, reason: "Prosple's answer has changed shape" };
  const cursor = Array.isArray(results.searchAfter) ? results.searchAfter.filter((v): v is string => typeof v === "string") : [];
  return {
    ok: true,
    resultCount: results.resultCount,
    searchAfter: cursor.length > 0 ? cursor : null,
    opportunities: records(results.opportunities),
  };
}

const SALARY_RATES: Record<string, string> = {
  annually: "per year",
  monthly: "per month",
  weekly: "per week",
  daily: "per day",
  hourly: "per hour",
};

// A role, or null when it isn't one we list: no id or title, expired, or closed for applications before now.
export function toJob(opportunity: Record<string, unknown>, origin: string, now: number): AtsJob | null {
  const valid = validJob(opportunity.id, opportunity.title);
  if (!valid || opportunity.expired === true) return null;
  const closesAt = isoDateOrNull(opportunity.applicationsCloseDate);
  if (closesAt && Date.parse(closesAt) < now) return null;
  const addresses = records(opportunity.geoAddresses);
  const remoteCountries = records(opportunity.remoteCountries).flatMap((c) => stringOrNull(c.country) ?? []);
  const places = addresses.map(
    (a) => [a.locality, a.region, a.country].map(stringOrNull).filter(Boolean).join(", ") || stringOrNull(a.label),
  );
  const employer = isRecord(opportunity.parentEmployer) ? stringOrNull(opportunity.parentEmployer.title) : null;
  const path = stringOrNull(opportunity.detailPageURL);
  // Its salary, as a line of the ad the pay reader understands: "Salary: $69,761 - $94,270 AUD per year".
  const salary = isRecord(opportunity.salary) ? opportunity.salary : {};
  const amounts = [opportunity.minSalary, opportunity.maxSalary].flatMap((n) =>
    typeof n === "number" && n > 0 ? [`$${n.toLocaleString("en-AU")}`] : [],
  );
  const rate = SALARY_RATES[String(salary.rate)];
  const aud = isRecord(salary.currency) && salary.currency.label === "AUD";
  const salaryLine =
    salary.type === "unpaid"
      ? "Unpaid"
      : opportunity.hideSalary !== true && amounts.length > 0 && rate && aud
        ? `Salary: ${[...new Set(amounts)].join(" - ")} AUD ${rate}`
        : null;
  const overview = isRecord(opportunity.overview) ? stringOrNull(opportunity.overview.fullText) : null;
  const raw = {
    id: valid.id,
    title: valid.title,
    employer,
    detail_page: path,
    created: isoDateOrNull(Number(opportunity.created) * 1000 || opportunity.created), // epoch seconds, as text
    applications_open: isoDateOrNull(opportunity.applicationsOpenDate),
    closes_at: closesAt,
    opportunity_types: records(opportunity.opportunityTypes).flatMap((t) => stringOrNull(t.label) ?? []),
    work_mode: stringOrNull(opportunity.workMode),
    locations: places.filter((p): p is string => !!p),
    remote_countries: remoteCountries,
    description: [overview, salaryLine && `<p>${salaryLine}</p>`].filter(Boolean).join("\n") || null,
  };
  return {
    boardJobId: valid.id,
    title: valid.title,
    // A remote role open to people in Australia is Australia's, with no city.
    ...placeJob({ locations: [...raw.locations, ...remoteCountries].map((text) => ({ text })) }),
    ...withMetadata("prosple", raw, valid.title),
    companyName: employer && normaliseCompanyName(employer),
    // Different employers' roles can share a title and place: each role is told apart by its own Prosple id.
    sharedId: `prosple:${valid.id}`,
    applyUrl: path && URL.canParse(path, origin) ? new URL(path, origin).href : null,
    // Applications may open later than the role is listed: until they do, it's dated when Prosple added it.
    updatedAt: raw.applications_open && Date.parse(raw.applications_open) <= now ? raw.applications_open : raw.created,
    raw,
  };
}
