import type { KnownCompany, KnownJob } from "../../../../database/queries/lists.js";
import type { AtsJob, FetchJobsResult, JobBoard } from "../boards/shared/http.js";
import type { ListRole } from "../boards/githubList.js";
import type { Company } from "../ingest/ingestJobs.js";
import { isPrivateBoard } from "../discovery/discoverCompanies.js";
import { employerKey, isEmployer, nameSimilarity, placesAgree, type Place, titleSimilarity, TITLE_MATCH, words } from "./fuzzy.js";
import { governmentPortal, isJobSiteHost, linksIn, sitemapSources, type EmployerSite, type Link } from "./employerSites.js";
import type { PoliteResult } from "./politeFetch.js";
import type { Verification, VerifiedAd } from "./verifyAd.js";
import { errorMessage } from "../../shared/errors.js";
import { adKey } from "../ingest/listDuplicates.js";
import type { Checkpoint } from "./checkpoint.js";

// Matches each of a list's roles to the employer's own ad, trying in order and stopping at the first verified match:
//   our_data     a job we already fetch from the employer's board
//   live_board   the employer's job board, found from its site or by its name; a board we support is added to
//                companies and fetched now, so its jobs come from the source from now on
//   careers_site the employer's careers pages and their search
//   sitemap      the employer's sitemaps (the crawl index we may read: Common Crawl's robots.txt disallows us)
// A role none of them finds is skipped with the reason, and searched for again the next night: nothing is stored for it.

export type Method = "our_data" | "live_board" | "careers_site" | "sitemap";
type SiteMethod = "careers_site" | "sitemap";

// An ad the list holds as its own job, as read back from the job's raw_data.
export type StoredAd = VerifiedAd & { method: SiteMethod };

export interface RoleOutcome {
  role: ListRole;
  status: "resolved" | "skipped";
  method: Method | null;
  jobId: string | null; // the employer board's job (our_data, live_board)
  applyUrl: string | null;
  score: number | null;
  reason: string | null;
  ad: VerifiedAd | null; // the ad found on the employer's site (careers_site, sitemap), saved as the list's own job
  checkedAt: string;
  // For a role not found: the employer's site, and the job sites (systems we don't fetch) its careers pages link to.
  site?: string | null;
  jobSites?: string[];
}

export interface ResolveDeps {
  knownCompanies: () => Promise<KnownCompany[]>;
  companyJobs: (companyIds: string[]) => Promise<KnownJob[]>;
  fetchBoard: (jobBoard: JobBoard, boardId: string) => Promise<FetchJobsResult>;
  boardAllowed: (jobBoard: JobBoard, boardId: string) => Promise<boolean>; // robots.txt lets us read its listings
  addCompany: (company: { name: string; job_board: string; company_board_id: string }) => Promise<KnownCompany>;
  ingest: (company: Company) => Promise<string[]>;
  findSite: (employer: string) => Promise<EmployerSite | null>;
  probeBoards: (employer: string) => Promise<{ jobBoard: JobBoard; boardId: string }[]>;
  verify: (url: string, role: ListRole, employerHosts: Set<string>) => Promise<Verification>;
  checkpoint?: Checkpoint; // employers already resolved by a run that stopped (lists:resolve --checkpoint)
  get: (url: string) => Promise<PoliteResult>;
  sitemap: (origin: string) => Promise<string[]>;
  now: () => number;
}

const CANDIDATE_SCORE = 0.6; // a link's text or URL words at least this close to the title is worth verifying
const MAX_VERIFIED_PER_ROLE = 3;
const PLACE_BONUS = 0.15;
// Boards whose listing API robots.txt disallows (api.smartrecruiters.com): never fetched or added.
const UNREADABLE_BOARDS = new Set<JobBoard>(["smartrecruiters", "github_list"]);

export async function resolveRoles(
  listId: string,
  roles: ListRole[],
  storedAds: Map<string, StoredAd>,
  deps: ResolveDeps,
  concurrency = 16, // employers at once; politeGet still sends any one host at most two requests at a time
): Promise<{ outcomes: RoleOutcome[]; added: KnownCompany[]; errors: string[] }> {
  const companies = (await deps.knownCompanies()).filter((c) => c.job_board !== "github_list" && c.id !== listId);
  const byEmployer = new Map<string, ListRole[]>();
  for (const role of roles) {
    const key = employerKey(role.company) || role.company.toLowerCase();
    byEmployer.set(key, [...(byEmployer.get(key) ?? []), role]);
  }
  const outcomes: RoleOutcome[] = [];
  const added: KnownCompany[] = [];
  const errors: string[] = [];
  // The employers with the most roles first, so the run doesn't end waiting on one big employer started last.
  const groups = [...byEmployer].sort((a, b) => b[1].length - a[1].length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < groups.length) {
      const [employer, group] = groups[next++]!;
      const resumed = deps.checkpoint?.done(employer);
      if (resumed && group.every((role) => resumed.some((outcome) => outcome.role.key === role.key))) {
        outcomes.push(...resumed.filter((outcome) => group.some((role) => role.key === outcome.role.key)));
        console.log(`github_list: ${++done}/${groups.length} employers; ${group[0]!.company}: resumed`);
        continue;
      }
      try {
        const result = await resolveEmployer(group, companies, storedAds, deps);
        deps.checkpoint?.save(employer, result.outcomes);
        outcomes.push(...result.outcomes);
        const found = result.outcomes.filter((o) => o.status === "resolved").length;
        console.log(`github_list: ${++done}/${groups.length} employers; ${group[0]!.company}: ${found}/${group.length} roles found`);
        added.push(...result.added);
        companies.push(...result.added);
      } catch (err) {
        // One employer's failure skips its roles for tonight; it never stops the rest.
        errors.push(`${group[0]!.company}: ${errorMessage(err)}`);
        for (const role of group) outcomes.push(skipped(role, `resolving failed: ${errorMessage(err)}`, deps));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, worker));
  return { outcomes, added, errors };
}

function skipped(role: ListRole, reason: string, deps: Pick<ResolveDeps, "now">, score: number | null = null): RoleOutcome {
  return {
    role,
    status: "skipped",
    method: null,
    jobId: null,
    applyUrl: null,
    score,
    reason,
    ad: null,
    checkedAt: new Date(deps.now()).toISOString(),
  };
}

function resolved(role: ListRole, method: Method, fields: Partial<RoleOutcome>, deps: Pick<ResolveDeps, "now">): RoleOutcome {
  return {
    role,
    status: "resolved",
    method,
    jobId: null,
    applyUrl: null,
    score: null,
    reason: null,
    ad: null,
    checkedAt: new Date(deps.now()).toISOString(),
    ...fields,
  };
}

// The listed job closest to the role by title, among those in a place that fits, when it scores at least TITLE_MATCH.
export function bestJob<T extends { title: string } & Place>(role: ListRole, jobs: T[]): { job: T; score: number } | null {
  const place = role.placeKnown ? role : { city: null, state: null };
  let best: { job: T; score: number } | null = null;
  for (const job of jobs) {
    if (!placesAgree(place, job)) continue;
    const score = titleSimilarity(role.title, job.title);
    if (!best || score > best.score) best = { job, score };
  }
  return best && best.score >= TITLE_MATCH ? best : null;
}

async function resolveEmployer(
  roles: ListRole[],
  companies: KnownCompany[],
  storedAds: Map<string, StoredAd>,
  deps: ResolveDeps,
): Promise<{ outcomes: RoleOutcome[]; added: KnownCompany[] }> {
  const employer = roles[0]!.company;
  const outcomes: RoleOutcome[] = [];
  const added: KnownCompany[] = [];
  // An ad is one role's, unless the list gives the same role twice (the same title in the same city): another role at
  // it is a wrong match. A role whose title says more ("Murarrie, Brisbane Administration Assistant QLD 4172") claims
  // its ad before one that says less ("Administration Assistant").
  let pending = [...roles].sort((a, b) => words(b.title).length - words(a.title).length);
  const holders = new Map<string, ListRole>();
  const take = (role: ListRole, outcome: RoleOutcome) => {
    outcomes.push(outcome);
    pending = pending.filter((r) => r !== role);
    const ad = adKey(outcome.ad?.url ?? null);
    if (ad && !holders.has(ad)) holders.set(ad, role);
  };
  const heldFrom = (role: ListRole) => (url: string) => {
    const holder = holders.get(adKey(url) ?? "");
    return holder !== undefined && !(words(holder.title).join(" ") === words(role.title).join(" ") && holder.city === role.city);
  };

  // a. Our own data: the employer's boards we already fetch.
  const known = companies.filter((c) => isEmployer(c.name, employer));
  if (known.length > 0) matchJobs(pending, await deps.companyJobs(known.map((c) => c.id)), "our_data", take, deps);
  if (pending.length === 0) return { outcomes, added };

  // An ad found on the employer's site on an earlier night (the list's own job) is checked again, not searched for
  // again. One that can't be checked tonight (a timeout) is kept as it was; one that's gone or changed is searched for
  // afresh.
  for (const role of [...pending]) {
    const stored = storedAds.get(role.key);
    if (!stored || heldFrom(role)(stored.url)) continue;
    const check = await deps.verify(stored.url, role, hostsOf([stored.url]));
    if (check.ok) take(role, resolved(role, stored.method, { ad: check.ad, applyUrl: check.ad.url, score: check.ad.score }, deps));
    else if (check.transient)
      take(
        role,
        resolved(role, stored.method, { ad: stored, applyUrl: stored.url, score: stored.score, reason: `kept: ${check.reason}` }, deps),
      );
  }
  if (pending.length === 0) return { outcomes, added };

  // b. The employer's live job boards: linked from its site, or answering to its name.
  const site = await deps.findSite(employer);
  const boards = dedupeBoards([
    ...(site?.boards ?? []).map((b) => ({ ...b, linked: true })),
    ...(await deps.probeBoards(employer)).map((b) => ({ ...b, linked: false })),
  ]);
  let boardFound = false;
  for (const board of boards) {
    if (pending.length === 0) break;
    if (UNREADABLE_BOARDS.has(board.jobBoard) || isPrivateBoard(board.jobBoard, board.boardId)) continue;
    const existing = companies.find(
      (c) => c.job_board === board.jobBoard && c.company_board_id.toLowerCase() === board.boardId.toLowerCase(),
    );
    if (existing) {
      boardFound = true;
      matchJobs(pending, await deps.companyJobs([existing.id]), "our_data", take, deps);
      continue;
    }
    if (!(await deps.boardAllowed(board.jobBoard, board.boardId))) continue;
    const listing = await deps.fetchBoard(board.jobBoard, board.boardId);
    if (!listing.ok) continue;
    const australian = listing.jobs.filter((job) => job.country === "Australia");
    const matched = pending.flatMap((role) => {
      const best = bestJob(role, australian);
      return best ? [{ role, ...best }] : [];
    });
    // A board answering to the employer's slug is the employer's only when its site links to it, its name is exactly
    // the employer's ("Kilo Health" isn't "Kilo"), or it lists the role and names no other employer.
    const named = listing.companyName;
    const ours =
      board.linked ||
      (named !== undefined && nameSimilarity(named, employer) === 1) ||
      (matched.length > 0 && (named === undefined || isEmployer(named, employer)));
    if (!ours || australian.length === 0) continue;
    boardFound = true;
    // A board's shorter name for the same employer ("Tennis" for "Tennis Australia") gives way to the list's.
    const name = named === undefined || (nameSimilarity(named, employer) === 1 && named.length < employer.length) ? employer : named;
    const company = await deps.addCompany({
      name,
      job_board: board.jobBoard,
      company_board_id: board.boardId,
    });
    added.push(company);
    const ingestErrors = await deps.ingest({ ...company, job_board: board.jobBoard });
    for (const error of ingestErrors) console.warn(`github_list: first fetch of ${board.jobBoard}/${board.boardId}: ${error}`);
    const saved = new Map((await deps.companyJobs([company.id])).map((job) => [job.board_job_id, job]));
    for (const { role, job, score } of matched) {
      const row = saved.get(job.boardJobId);
      if (row) take(role, resolved(role, "live_board", { jobId: row.id, applyUrl: row.apply_url, score }, deps));
    }
  }

  // c. The employer's careers pages, and their search.
  let lastRejection: { reason: string; score?: number } | null = null;
  if (site) {
    for (const role of [...pending]) {
      const found = await verifyFirst(
        role,
        candidates(
          role,
          site.links.map((l) => ({ url: l.url, text: l.text })),
        ),
        site.hosts,
        heldFrom(role),
        deps,
      );
      if (found.ok) take(role, resolved(role, "careers_site", { ad: found.ad, applyUrl: found.ad.url, score: found.ad.score }, deps));
      else if (found.rejection) lastRejection = found.rejection;
    }
    for (const searchUrl of site.searchUrls) {
      for (const role of [...pending]) {
        const page = await deps.get(searchUrl.replace("{q}", encodeURIComponent(words(role.title).slice(0, 5).join(" "))));
        if (!page.ok) continue;
        const found = await verifyFirst(role, candidates(role, linksIn(page.text, page.url)), site.hosts, heldFrom(role), deps);
        if (found.ok) take(role, resolved(role, "careers_site", { ad: found.ad, applyUrl: found.ad.url, score: found.ad.score }, deps));
        else if (found.rejection) lastRejection = found.rejection;
      }
    }
  }

  // d. The employer's sitemaps: its site's, its careers hosts', and the job sites it links to (its paths there only);
  // and for a state government body, its state's job portal.
  const portal = governmentPortal(employer, site?.origin ?? null);
  if ((site || portal) && pending.length > 0) {
    const sources = [...(site ? sitemapSources(site) : []), ...(portal ? [portal] : [])];
    const hosts = new Set([...(site?.hosts ?? []), ...(portal ? [new URL(portal.origin).hostname] : [])]);
    const urls: string[] = [];
    for (const { origin, prefixes } of sources) {
      const listed = await deps.sitemap(origin);
      urls.push(...(prefixes ? listed.filter((url) => prefixes.some((prefix) => new URL(url).pathname.startsWith(prefix))) : listed));
    }
    const links = urls.map((url) => ({ url, text: slugWords(url) }));
    for (const role of [...pending]) {
      const found = await verifyFirst(role, candidates(role, links), hosts, heldFrom(role), deps);
      if (found.ok) take(role, resolved(role, "sitemap", { ad: found.ad, applyUrl: found.ad.url, score: found.ad.score }, deps));
      else if (found.rejection) lastRejection = found.rejection;
    }
  }

  const reason =
    !site && !boardFound
      ? "no site or job board found for the employer"
      : lastRejection
        ? `closest ad rejected: ${lastRejection.reason}`
        : site
          ? "no ad for the role on the employer's site or boards"
          : "the employer's board doesn't list the role";
  const jobSites = site ? [...site.hosts].filter(isJobSiteHost).sort() : [];
  for (const role of pending)
    outcomes.push({ ...skipped(role, reason, deps, lastRejection?.score ?? null), site: site?.origin ?? null, jobSites });
  return { outcomes, added };
}

function matchJobs(
  pending: ListRole[],
  jobs: KnownJob[],
  method: Method,
  take: (role: ListRole, outcome: RoleOutcome) => void,
  deps: Pick<ResolveDeps, "now">,
): void {
  for (const role of [...pending]) {
    const best = bestJob(role, jobs);
    if (best) take(role, resolved(role, method, { jobId: best.job.id, applyUrl: best.job.apply_url, score: best.score }, deps));
  }
}

function dedupeBoards<T extends { jobBoard: JobBoard; boardId: string; linked: boolean }>(boards: T[]): T[] {
  const seen = new Map<string, T>();
  for (const board of boards) {
    const key = `${board.jobBoard}:${board.boardId.toLowerCase()}`;
    if (!seen.has(key)) seen.set(key, board);
  }
  return [...seen.values()];
}

// A URL's path as words: ".../job/Sydney/Graduate-Analyst_R123" -> "job sydney graduate analyst r123".
export function urlWords(url: string): string {
  try {
    return words(decodeURIComponent(new URL(url).pathname)).join(" ");
  } catch {
    return "";
  }
}

// The words of the part of a URL's path that names the job: its wordiest segment ("/513/cw/en/job/7/finance-intern" ->
// "finance intern"), else the whole path's words.
export function slugWords(url: string): string {
  let segments: string[];
  try {
    segments = decodeURIComponent(new URL(url).pathname).split("/");
  } catch {
    return "";
  }
  const wordy = segments
    .map((segment) => words(segment.replace(/\.[a-z]{2,5}$/i, "")).filter((word) => /[a-z]/i.test(word)))
    .filter((segmentWords) => segmentWords.length >= 2)
    .sort((a, b) => b.length - a.length)[0];
  return wordy ? wordy.join(" ") : urlWords(url);
}

// Links worth verifying for the role, closest title first, a link naming the role's place (or Australia) counting as
// closer by PLACE_BONUS: an employer abroad lists the same title in many cities.
function candidates(role: ListRole, links: Link[]): Link[] {
  const place = new Set(words([role.city, role.state, role.location, "Australia"].filter(Boolean).join(" ")));
  const namesPlace = (link: Link) => words(`${link.text} ${urlWords(link.url)}`).some((word) => place.has(word));
  const scored = links
    .map((link) => ({
      link,
      score: Math.max(
        titleSimilarity(role.title, link.text),
        titleSimilarity(role.title, urlWords(link.url)),
        titleSimilarity(role.title, slugWords(link.url)),
      ),
    }))
    .filter((c) => c.score >= CANDIDATE_SCORE)
    .map((c) => ({ ...c, rank: c.score + (namesPlace(c.link) ? PLACE_BONUS : 0) }))
    .sort((a, b) => b.rank - a.rank);
  const seen = new Set<string>();
  return scored.map((c) => c.link).filter((link) => !seen.has(link.url) && seen.add(link.url));
}

async function verifyFirst(
  role: ListRole,
  links: Link[],
  hosts: Set<string>,
  held: (url: string) => boolean,
  deps: ResolveDeps,
): Promise<{ ok: true; ad: VerifiedAd } | { ok: false; rejection: { reason: string; score?: number } | null }> {
  let rejection: { reason: string; score?: number } | null = null;
  for (const link of links.filter((l) => !held(l.url)).slice(0, MAX_VERIFIED_PER_ROLE)) {
    const check = await deps.verify(link.url, role, hosts);
    if (check.ok && held(check.ad.url)) continue; // redirected to an ad another role holds
    if (check.ok) return check;
    if (!rejection || (check.score ?? 0) > (rejection.score ?? 0)) rejection = { reason: check.reason, score: check.score };
  }
  return { ok: false, rejection };
}

function hostsOf(urls: string[]): Set<string> {
  return new Set(urls.map((url) => new URL(url).hostname.toLowerCase()));
}

// The list's own job for an ad found on the employer's site: everything in it is the employer's ad, except the
// employer's name and place when the ad leaves them out (facts the list gives). It has the same board_job_id and
// sharedId as the role's job as listed (listedJob), so the ad replaces that job in place when it's found.
export function adJob(role: ListRole, ad: VerifiedAd, method: SiteMethod): Omit<AtsJob, "metadata"> {
  const company = ad.employer && isEmployer(ad.employer, role.company) ? ad.employer : role.company;
  const city = ad.city ?? (ad.state ? null : role.city);
  const state = ad.state ?? role.state;
  return {
    boardJobId: role.key,
    title: ad.title,
    city,
    state,
    country: "Australia",
    applyUrl: ad.url,
    updatedAt: ad.datePosted && !Number.isNaN(Date.parse(ad.datePosted)) ? new Date(ad.datePosted).toISOString() : null,
    companyName: company,
    sharedId: `github_list:${role.key}`,
    locationText: ad.location,
    raw: {
      source: "employer_ad",
      method,
      role_key: role.key,
      url: ad.url,
      title: ad.title,
      employer: ad.employer,
      description: ad.description,
      date_posted: ad.datePosted,
      employment_type: ad.employmentType,
      location: ad.location,
      in_australia: ad.inAustralia,
      city: ad.city,
      state: ad.state,
      score: ad.score,
    },
  };
}

// The list's own job for a role whose employer's ad wasn't found: the role as the list gives it, with no description.
// Its link is the role's listing on the list's site.
export function listedJob(role: ListRole): Omit<AtsJob, "metadata"> {
  return {
    boardJobId: role.key,
    title: role.title,
    city: role.city,
    state: role.state,
    country: "Australia", // the list is of Australian roles: one placed elsewhere ("Vienna") is kept with no city
    applyUrl: role.link,
    updatedAt: role.postedAt,
    companyName: role.company || null,
    sharedId: `github_list:${role.key}`,
    locationText: role.location,
    raw: {
      source: "list_role",
      role_key: role.key,
      list_ids: role.ids,
      company: role.company || null,
      title: role.title,
      location: role.location,
      posted_date: role.postedAt,
      key_skills: role.skills,
      salary: role.salary,
      link: role.link,
    },
  };
}

// The ad a stored list job was made from (adJob's raw), for keeping it unchanged on a night it can't be checked.
export function storedAd(raw: Record<string, unknown>): StoredAd | null {
  if (raw.source !== "employer_ad" || typeof raw.url !== "string" || typeof raw.title !== "string") return null;
  if (raw.method !== "careers_site" && raw.method !== "sitemap") return null;
  const str = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    method: raw.method,
    url: raw.url,
    title: raw.title,
    score: typeof raw.score === "number" ? raw.score : 0,
    employer: str(raw.employer),
    description: str(raw.description),
    datePosted: str(raw.date_posted),
    employmentType: str(raw.employment_type),
    location: str(raw.location),
    inAustralia: typeof raw.in_australia === "boolean" ? raw.in_australia : null,
    city: str(raw.city),
    state: str(raw.state),
  };
}
