import { addCompany, loadCompanyJobs, loadKnownCompanies, loadListAds } from "../../../../database/queries/lists.js";
import { fetchJobs } from "../boards/index.js";
import { readListRoles } from "../boards/githubList.js";
import { jobMetadata } from "../metadata.js";
import type { FetchJobsResult, JobBoard } from "../boards/shared/http.js";
import { companyHost, withHostLock, type Company } from "../ingest/ingestJobs.js";
import { findEmployerSite, probeBoards, sitemapUrls } from "./employerSites.js";
import { nameVariants } from "./fuzzy.js";
import { allowedByRobots, politeGet } from "./politeFetch.js";
import { adJob, resolveRoles, storedAd, type ResolveDeps, type RoleOutcome, type StoredAd } from "./resolveRoles.js";
import { verifyAd } from "./verifyAd.js";
import { numberSettings } from "../../shared/env.js";

// A GitHub list's roles as the list's own jobs: only the ads found on employers' own sites. A role found on an
// employer's job board is that board's job, saved with its company; one found nowhere is left out tonight and searched
// for again tomorrow.

// A list that suddenly names far fewer of the roles it was holding has probably changed format: it's treated as a
// failed fetch, so nothing is closed.
const MIN_STILL_LISTED = 0.5;
const MIN_HELD_FOR_CHECK = 10;

interface ListRun {
  result: FetchJobsResult;
  outcomes: RoleOutcome[];
  added: { name: string; job_board: string; company_board_id: string }[];
  errors: string[];
}

// The listing request each board's fetcher sends first: robots.txt must allow it before a board found for a list is
// read or added.
export function listingUrl(jobBoard: JobBoard, boardId: string): string | null {
  const id = encodeURIComponent(boardId);
  switch (jobBoard) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${id}/jobs`;
    case "lever":
      return `https://api.lever.co/v0/postings/${id}?mode=json`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${id}`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${id}`;
    case "workday": {
      const m = boardId.match(/^([^./]+)\.(wd\d+)\/(.+)$/);
      return m ? `https://${m[1]}.${m[2]}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}/jobs` : null;
    }
    case "teamtailor":
      return `https://${id}.teamtailor.com/jobs.json`;
    case "recruitee":
      return `https://${id}.recruitee.com/api/offers/`;
    case "breezy":
      return `https://${id}.breezy.hr/json`;
    case "pinpoint":
      return `https://${id}.pinpointhq.com/postings.json`;
    case "bamboohr":
      return `https://${id}.bamboohr.com/careers/list`;
    default:
      return null; // not read for a list
  }
}

export function defaultDeps(ingest: (company: Company) => Promise<string[]>): ResolveDeps {
  return {
    knownCompanies: loadKnownCompanies,
    companyJobs: loadCompanyJobs,
    // One request at a time per board host, as the nightly sync does, so a board found for many employers isn't crowded.
    fetchBoard: (jobBoard, boardId) => withHostLock(companyHost(jobBoard, boardId), () => fetchJobs(jobBoard, boardId)),
    boardAllowed: async (jobBoard, boardId) => {
      const url = listingUrl(jobBoard, boardId);
      return url !== null && (await allowedByRobots(url));
    },
    addCompany,
    ingest,
    // Each name the employer goes by, until one has a site; boards for its first two names.
    findSite: async (employer) => {
      for (const name of nameVariants(employer)) {
        const site = await findEmployerSite(name);
        if (site) return site;
      }
      return null;
    },
    probeBoards: async (employer) =>
      (
        await Promise.all(
          nameVariants(employer)
            .slice(0, 2)
            .map((name) => probeBoards(name)),
        )
      ).flat(),
    verify: (url, role, hosts) => verifyAd(url, role, hosts),
    get: (url) => politeGet(url, { accept: "text/html,application/xhtml+xml" }),
    sitemap: (origin) => sitemapUrls(origin),
    now: Date.now,
  };
}

// Reads the list, finds each role's ad, and returns the ads found on employers' sites as the list's jobs. listId is
// the list's companies row, or null to find ads (and add employers' boards) without holding any job of the list's own.
export async function fetchListJobs(
  repo: string,
  listId: string | null,
  deps: ResolveDeps,
  loadAds: typeof loadListAds = loadListAds,
): Promise<ListRun> {
  const read = await readListRoles(repo);
  if (!read.ok) return { result: { ok: false, reason: read.reason }, outcomes: [], added: [], errors: [] };
  if (read.unparsed > 0) console.warn(`github_list ${repo}: ${read.unparsed} rows couldn't be read`);

  const stored = new Map<string, StoredAd>();
  if (listId) {
    for (const [key, raw] of await loadAds(listId)) {
      const ad = storedAd(raw);
      if (ad) stored.set(key, ad);
    }
  }
  const listed = new Set(read.roles.map((role) => role.key));
  const stillListed = [...stored.keys()].filter((key) => listed.has(key)).length;
  if (stored.size >= MIN_HELD_FOR_CHECK && stillListed < stored.size * MIN_STILL_LISTED) {
    const reason = `the list names only ${stillListed} of the ${stored.size} roles held: treated as a format change, nothing closed`;
    return { result: { ok: false, reason }, outcomes: [], added: [], errors: [] };
  }

  const { outcomes, added, errors } = await resolveRoles(listId ?? "", read.roles, stored, deps, numberSettings.listConcurrency());
  const jobs = outcomes.flatMap((outcome) => {
    if (outcome.status !== "resolved" || !outcome.ad || (outcome.method !== "careers_site" && outcome.method !== "sitemap")) return [];
    const job = adJob(outcome.role, outcome.ad, outcome.method);
    return [{ ...job, metadata: jobMetadata("github_list", job.raw, { title: job.title }) }];
  });
  return { result: { ok: true, jobs }, outcomes, added, errors };
}

// One line per method and per skip reason, for the logs.
export function summarise(outcomes: RoleOutcome[]): string {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    const key = outcome.status === "resolved" ? outcome.method! : `skipped: ${outcome.reason?.replace(/:.*/, "")}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${key} ${n}`)
    .join(", ");
}
