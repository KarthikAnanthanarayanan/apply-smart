import { addCompany, loadCompanyJobs, loadKnownCompanies, loadListAds } from "../../../../database/queries/lists.js";
import { fetchJobs } from "../boards/index.js";
import { readListRoles } from "../boards/githubList.js";
import { jobMetadata } from "../metadata.js";
import type { AtsJob, FetchJobsResult, JobBoard } from "../boards/shared/http.js";
import { companyHost, withHostLock, type Company } from "../ingest/ingestJobs.js";
import { findEmployerSite, probeBoards, sitemapUrls } from "./employerSites.js";
import { nameVariants } from "./fuzzy.js";
import { allowedByRobots, politeGet } from "./politeFetch.js";
import { closeRenderer } from "./render.js";
import { adJob, listedJob, resolveRoles, storedAd, type ResolveDeps, type RoleOutcome, type StoredAd } from "./resolveRoles.js";
import type { ListRole } from "../boards/githubList.js";
import { adKey, findEmployerJobs } from "../ingest/listDuplicates.js";
import { saysApplicationsClosed } from "../ingest/notAnOpening.js";
import { verifyAd } from "./verifyAd.js";
import { numberSettings } from "../../shared/env.js";
import { fileCheckpoint } from "./checkpoint.js";

// A GitHub list's roles, each covered by exactly one job:
//   a  the employer's ad found on its own site (careers pages, sitemaps), held as the list's job
//   b  a job on one of the employer's boards we fetch (one found tonight is added as a company and fetched)
//   c  the role as the list gives it (title, employer, place, posted date, skills, stated salary and its listing's
//      link), held as the list's job, when no ad of the employer's is found; it's searched for again every night, and
//      the employer's ad replaces it when found.

// A list that suddenly names far fewer of the roles it was holding has probably changed format: it's treated as a
// failed fetch, so nothing is closed.
const MIN_STILL_LISTED = 0.5;
const MIN_HELD_FOR_CHECK = 10;

export type CoverType = "a" | "b" | "c";

// What covers a role: the employer board's job (b), or the list's job with this board_job_id (a, c).
export interface RoleCover {
  role: ListRole;
  type: CoverType;
  jobId: string | null; // b
  boardJobId: string | null; // a, c
}

export interface ListRun {
  result: FetchJobsResult;
  outcomes: RoleOutcome[];
  covers: RoleCover[];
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
    case "tiktok":
      return "https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts";
    case "oracle": {
      const m = boardId.match(/^([a-z0-9-]+(?:\.[a-z0-9-]+){1,3})\/([a-z0-9_]+)$/i);
      return m ? `https://${m[1]!.toLowerCase()}.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions` : null;
    }
    case "pageup": {
      const m = boardId.match(/^(\d+)\/([a-z0-9]+)$/i);
      return m ? `https://careers.pageuppeople.com/${m[1]}/${m[2]}/en/listing/` : null;
    }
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

// Reads the list, looks for each role's ad, and returns the list's own jobs (a and c) with what covers every role.
// listId is the list's companies row, or null to look for ads (and add employers' boards) without holding any job.
export async function fetchListJobs(
  repo: string,
  listId: string | null,
  deps: ResolveDeps,
  loadAds: typeof loadListAds = loadListAds,
  employerJobs: typeof findEmployerJobs = findEmployerJobs,
): Promise<ListRun> {
  const read = await readListRoles(repo);
  if (!read.ok) return { result: { ok: false, reason: read.reason }, outcomes: [], covers: [], added: [], errors: [] };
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
    return { result: { ok: false, reason }, outcomes: [], covers: [], added: [], errors: [] };
  }

  // A role with no employer named can only be kept as the list gives it.
  const named = read.roles.filter((role) => role.company !== "");
  // The headless browser some pages need is closed once every employer has been searched.
  // A one-off run (lists:resolve --checkpoint) resumes from the employers it already finished.
  const checkpointPath = process.env.LIST_CHECKPOINT?.trim();
  const withCheckpoint = listId && checkpointPath ? { ...deps, checkpoint: fileCheckpoint(checkpointPath, listId) } : deps;
  const { outcomes, added, errors } = await resolveRoles(
    listId ?? "",
    named,
    stored,
    withCheckpoint,
    numberSettings.listConcurrency(),
  ).finally(closeRenderer);
  const outcomeOf = new Map(outcomes.map((outcome) => [outcome.role.key, outcome]));

  // Each role's own job, before checking it against the employers' boards: its ad, unless the ad says applications
  // have closed (then the list's word that it's open stands, with the list's link), else the role as listed.
  const own = read.roles.map((role) => {
    const outcome = outcomeOf.get(role.key);
    if (outcome?.status === "resolved" && outcome.jobId) return { role, boardJob: outcome.jobId };
    const ad = outcome?.status === "resolved" && outcome.ad && isSiteMethod(outcome.method) ? outcome.ad : null;
    if (ad && !saysApplicationsClosed({ description: ad.description }))
      return { role, job: adJob(role, ad, outcome!.method as "careers_site") };
    return { role, job: listedJob(role) };
  });
  // A job one of the employer's boards already lists (the same ad, or the same title and place) is that board's.
  const candidates = own.filter((o) => o.job);
  const boardJobs = await employerJobs(
    candidates.map(({ job }) => ({
      title: job!.title,
      city: job!.city,
      state: job!.state,
      apply_url: job!.applyUrl,
      company_name: job!.companyName ?? null,
    })),
  );
  const boardJobOf = new Map(candidates.map((o, i) => [o.role.key, boardJobs[i] ?? null]));

  const covers: RoleCover[] = [];
  const jobs: AtsJob[] = [];
  const heldAd = new Map<string, string>(); // an ad's key -> the role whose job holds it
  for (const { role, boardJob, job } of own) {
    const onBoard = boardJob ?? boardJobOf.get(role.key) ?? null;
    if (onBoard) {
      covers.push({ role, type: "b", jobId: onBoard, boardJobId: null });
      continue;
    }
    const type: CoverType = job!.raw.source === "employer_ad" ? "a" : "c";
    // Two roles found at the same ad are one job.
    const ad = type === "a" ? adKey(job!.applyUrl) : null;
    const holder = ad ? heldAd.get(ad) : undefined;
    if (holder) {
      covers.push({ role, type, jobId: null, boardJobId: holder });
      continue;
    }
    if (ad) heldAd.set(ad, role.key);
    jobs.push({ ...job!, metadata: jobMetadata("github_list", job!.raw, { title: job!.title }) });
    covers.push({ role, type, jobId: null, boardJobId: role.key });
  }
  return { result: { ok: true, jobs }, outcomes, covers, added, errors };
}

function isSiteMethod(method: RoleOutcome["method"]): boolean {
  return method === "careers_site" || method === "sitemap";
}

// One line: how many roles each kind of job covers.
export function summariseCovers(covers: RoleCover[]): string {
  const count = (type: CoverType) => covers.filter((c) => c.type === type).length;
  return `a (employer's ad) ${count("a")}, b (employer's board) ${count("b")}, c (as listed) ${count("c")}`;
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
