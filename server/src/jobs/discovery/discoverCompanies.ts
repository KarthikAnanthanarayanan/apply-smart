import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { loadSavedBoards, upsertCompanies } from "../../../../database/queries/companies.js";
import { getSetting, LAST_CC_INDEX, setSetting } from "../../../../database/queries/settings.js";
import { fetchJobs } from "../boards/index.js";
import type { JobBoard } from "../boards/shared/http.js";
import { isTransientFailure, type FetchJobsResult } from "../boards/shared/http.js";
import { companyHost, withHostLock } from "../ingest/ingestJobs.js";
import { errorMessage } from "../../shared/errors.js";
import { companyNameFor } from "../companyNames.js";
import { isIntermediary } from "../intermediaries.js";

interface CompanyCandidate {
  job_board: JobBoard;
  company_board_id: string;
}

interface VerifiedCompany extends CompanyCandidate {
  name: string;
  intermediary: boolean;
}

const CC_INDEXES_URL = "https://data.commoncrawl.org/cc-index/collections";

// What to ask Common Crawl for, and how to read the board id out of each captured URL.
const SOURCES: {
  query: string;
  jobBoard: JobBoard;
  extract: (url: URL) => string | null;
}[] = [
  {
    query: "boards.greenhouse.io/*",
    jobBoard: "greenhouse",
    extract: firstPathSegment,
  },
  {
    query: "job-boards.greenhouse.io/*",
    jobBoard: "greenhouse",
    extract: firstPathSegment,
  },
  {
    query: "boards.eu.greenhouse.io/*",
    jobBoard: "greenhouse",
    extract: firstPathSegment,
  },
  {
    query: "job-boards.eu.greenhouse.io/*",
    jobBoard: "greenhouse",
    extract: firstPathSegment,
  },
  { query: "jobs.lever.co/*", jobBoard: "lever", extract: firstPathSegment },
  { query: "jobs.eu.lever.co/*", jobBoard: "lever", extract: euLeverBoard }, // jobs.eu.lever.co/{company} -> "eu/{company}"
  { query: "jobs.ashbyhq.com/*", jobBoard: "ashby", extract: firstPathSegment },
  {
    query: "apply.workable.com/*",
    jobBoard: "workable",
    extract: firstPathSegment,
  }, // apply.workable.com/{token}
  { query: "*.teamtailor.com", jobBoard: "teamtailor", extract: subdomain }, // {token}.teamtailor.com
  { query: "*.bamboohr.com", jobBoard: "bamboohr", extract: subdomain }, // {token}.bamboohr.com
  { query: "*.recruitee.com", jobBoard: "recruitee", extract: subdomain }, // {token}.recruitee.com
  { query: "*.breezy.hr", jobBoard: "breezy", extract: subdomain }, // {token}.breezy.hr
  { query: "*.pinpointhq.com", jobBoard: "pinpoint", extract: subdomain }, // {token}.pinpointhq.com
  { query: "*.jobs.personio.com", jobBoard: "personio", extract: personioBoard }, // {token}.jobs.personio.com
  { query: "*.jobs.personio.de", jobBoard: "personio", extract: personioBoard }, // {token}.jobs.personio.de
  { query: "jobs.smartrecruiters.com/*", jobBoard: "smartrecruiters", extract: firstPathSegment }, // jobs.smartrecruiters.com/{company}
  { query: "careers.smartrecruiters.com/*", jobBoard: "smartrecruiters", extract: firstPathSegment }, // careers.smartrecruiters.com/{company}
  { query: "ats.rippling.com/*", jobBoard: "rippling", extract: ripplingBoard }, // ats.rippling.com/{locale}/{board}/jobs
  { query: "clientapps.jobadder.com/*", jobBoard: "jobadder", extract: jobAdderBoard }, // clientapps.jobadder.com/{client}/{name}
  { query: "*.myworkdayjobs.com", jobBoard: "workday", extract: workdayBoard }, // {host}.wdN.myworkdayjobs.com/{site}
];

// Subdomains of the board domains that are the board company's own sites, not a customer's board.
const NON_COMPANY_SUBDOMAINS = new Set([
  "www",
  "app",
  "api",
  "cdn",
  "status",
  "support",
  "help",
  "docs",
  "career",
  "careers",
  "jobs",
  "marketplace",
  "partners",
  "community",
  "signup",
  "login",
  "assets",
  "static",
  "blog",
  "go",
  "info",
  "mail",
]);

// First path segments on the board domains that are site paths, not company boards.
const NON_COMPANY_SEGMENTS = new Set([
  "embed",
  "j",
  "api",
  "v0",
  "v1",
  "jobs",
  "job_board",
  "job-board",
  "static",
  "assets",
  "include",
  "js",
  "css",
  "images",
  "img",
  "fonts",
  "favicon.ico",
  "robots.txt",
  "sitemap",
  "sitemap.xml",
  "search",
  "login",
  "privacy",
  "terms",
  "oneclick-ui",
]);
const PRIVATE_WORKDAY_SITE =
  /internal|private|confidential|referral|redeploy|displaced|employee|non-?compet|non-?public|hidden|link-?only/i;
const PRIVATE_BOARD = /internal|confidential|referral|redeploy|displaced|employees-?only/i;
const PUBLIC_DESPITE_NAME = new Set(["workday:cba.wd3/private_ad"]);

export function isPrivateBoard(jobBoard: JobBoard, boardId: string): boolean {
  if (PUBLIC_DESPITE_NAME.has(`${jobBoard}:${boardId.toLowerCase()}`)) return false;
  if (jobBoard === "workday") return PRIVATE_WORKDAY_SITE.test(boardId.split("/")[1] ?? "");
  return PRIVATE_BOARD.test(boardId);
}

const VALID_SEGMENT = /^[a-z0-9][a-z0-9 ._-]*$/;
const FILE_EXTENSION = /\.(txt|xml|ico|js|css|map|png|jpe?g|gif|svg|webp|json|html?|php)$/;

const CC_DELAY_MS = 1_000;
const CC_RETRY_DELAY_MS = 5_000;
const CC_MAX_ATTEMPTS = 5; // a failed block loses every board in it.
const CC_TIMEOUT_MS = 120_000; // cluster.idx is about 100MB
const VERIFY_DELAY_MS = 1_000;
const VERIFY_RETRY_PAUSE_MS = 60_000; // before boards that failed for a passing reason are tried again

type CcResult = { ok: true; body: Buffer } | { ok: false; status: number | null; reason: string };

let lastCcRequestEndedAt = 0;

// Sends a GET request to Common Crawl, CC_DELAY_MS apart. Retries, backing off, when the server is busy.
async function ccGet(url: string, range?: string): Promise<CcResult> {
  for (let attempt = 1; ; attempt++) {
    const wait = lastCcRequestEndedAt + CC_DELAY_MS - Date.now();
    if (wait > 0) await sleep(wait);

    try {
      const res = await fetch(url, {
        headers: range ? { Range: `bytes=${range}` } : {},
        signal: AbortSignal.timeout(CC_TIMEOUT_MS),
      });
      if (isBusy(res.status) && attempt < CC_MAX_ATTEMPTS) {
        console.warn(`Common Crawl ${res.status}, retrying: ${url}`);
        await res.body?.cancel();
        await sleep(CC_RETRY_DELAY_MS * attempt);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return {
          ok: false,
          status: res.status,
          reason: `HTTP ${res.status} ${res.statusText}`,
        };
      }
      return { ok: true, body: Buffer.from(await res.arrayBuffer()) };
    } catch (err) {
      if (attempt < CC_MAX_ATTEMPTS) {
        console.warn(`Common Crawl request failed, retrying: ${url}`);
        await sleep(CC_RETRY_DELAY_MS * attempt);
        continue;
      }
      return {
        ok: false,
        status: null,
        reason: errorMessage(err),
      };
    } finally {
      lastCcRequestEndedAt = Date.now();
    }
  }
}

// Common Crawl is overloaded (5xx, its "Slow Down" 503) or rate limiting us (429).
export function isBusy(status: number): boolean {
  return status === 429 || status >= 500;
}

// The id of Common Crawl's newest snapshot of the web: "CC-MAIN-2026-44".
async function getNewestIndexId(): Promise<string> {
  const url = `${CC_INDEXES_URL}/index.html`;
  const res = await ccGet(url);
  if (!res.ok) throw new Error(`Could not fetch ${url}: ${res.reason}`);
  // Index ids are "CC-MAIN-YYYY-WW", so largest is newest.
  const ids = (res.body.toString().match(/CC-MAIN-\d{4}-\d{2}/g) ?? []).sort();
  const newest = ids.at(-1);
  if (!newest) throw new Error(`No CC-MAIN-YYYY-WW index ids found in ${url}`);
  return newest;
}

// A snapshot's URL info to be saved
interface Block {
  key: string;
  file: string;
  offset: number;
  length: number;
}

async function loadBlocks(indexId: string): Promise<Block[]> {
  const res = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/cluster.idx`);
  if (!res.ok) throw new Error(`${indexId}: could not fetch cluster.idx: ${res.reason}`);
  return res.body
    .toString()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      // "com,workable,apply)/acme 20261005124020\tcdx-00187.gz\t123456\t250267\t187"
      const [keyAndTime, file, offset, length] = line.split("\t");
      return {
        key: keyAndTime!.split(" ")[0]!,
        file: file!,
        offset: Number(offset),
        length: Number(length),
      };
    });
}

// "apply.workable.com/*" -> "com,workable,apply)/", "*.teamtailor.com" -> "com,teamtailor," (subdomains only).
function surtPrefix(query: string): string {
  const reverse = (host: string) => host.split(".").reverse().join(",");
  return query.startsWith("*.") ? `${reverse(query.slice(2))},` : `${reverse(query.replace(/\/\*$/, ""))})/`;
}

// The blocks that can hold keys starting with prefix: the one the prefix starts in, then each block starting with it.
function blocksFor(blocks: Block[], prefix: string): Block[] {
  const first = blocks.findIndex((block) => block.key >= prefix);
  if (first === -1) return blocks.slice(-1);
  let end = first;
  while (end < blocks.length && blocks[end]!.key.startsWith(prefix)) end++;
  return blocks.slice(Math.max(first - 1, 0), end);
}

// The captured URLs in a block whose keys start with prefix, or null when the block couldn't be read.
export async function readBlock(indexId: string, block: Block, prefix: string): Promise<string[] | null> {
  const res = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/${block.file}`, `${block.offset}-${block.offset + block.length - 1}`);
  if (!res.ok) {
    console.warn(`${indexId} ${block.file}@${block.offset}: ${res.reason}, skipped`);
    return null;
  }

  // A cut-short or garbled block fails like an unreachable one, and is tried again at the end, instead of failing the
  // whole run.
  let lines: string[];
  try {
    lines = gunzipSync(res.body).toString().split("\n");
  } catch (err) {
    console.warn(`${indexId} ${block.file}@${block.offset}: ${errorMessage(err)}, skipped`);
    return null;
  }

  // Each line: "<key> <timestamp> {json with url}"
  const urls: string[] = [];
  for (const line of lines) {
    if (!line.startsWith(prefix)) continue;
    try {
      const url: unknown = JSON.parse(line.slice(line.indexOf("{"))).url;
      if (typeof url === "string") urls.push(url);
    } catch {
      continue;
    }
  }
  return urls;
}

function firstPathSegment(url: URL): string | null {
  let firstSegment = url.pathname.split("/").find((s) => s !== "");
  if (!firstSegment) return null;
  // Greenhouse embeds name the board in the query: /embed/job_board?for=acme
  if (firstSegment === "embed") {
    firstSegment = url.searchParams.get("for") ?? undefined;
    if (!firstSegment) return null;
  }

  let id: string;
  try {
    id = decodeURIComponent(firstSegment).trim().toLowerCase();
  } catch {
    return null;
  }

  if (!VALID_SEGMENT.test(id)) return null;
  if (NON_COMPANY_SEGMENTS.has(id) || FILE_EXTENSION.test(id)) return null;
  return id;
}

function euLeverBoard(url: URL): string | null {
  const id = firstPathSegment(url);
  return id && `eu/${id}`;
}

// acme.teamtailor.com -> "acme"
function subdomain(url: URL): string | null {
  const labels = url.hostname.toLowerCase().split(".");
  if (labels.length !== 3) return null;
  const id = labels[0]!;
  return /^[a-z0-9][a-z0-9-]*$/.test(id) && !NON_COMPANY_SUBDOMAINS.has(id) ? id : null;
}

// ats.rippling.com/en-AU/acme/jobs/123 -> "acme": the first path segment after any locale.
function ripplingBoard(url: URL): string | null {
  const segments = url.pathname.split("/").filter((s) => s !== "");
  const first = /^[a-z]{2}(-[a-z0-9]{2,3})?$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
  if (!first) return null;
  return firstPathSegment(new URL(`https://ats.rippling.com/${first}`));
}

// clientapps.jobadder.com/10107/team-rehab-solutions/1136391/speech-pathologist -> "10107/team-rehab-solutions"
function jobAdderBoard(url: URL): string | null {
  const [client, name] = url.pathname.split("/").filter((s) => s !== "");
  if (!client || !/^\d+$/.test(client) || !name) return null;
  const id = firstPathSegment(new URL(`https://clientapps.jobadder.com/${name}`));
  return id && !/^\d+$/.test(id) ? `${client}/${id}` : null;
}

// acme.jobs.personio.com -> "acme"
function personioBoard(url: URL): string | null {
  const [, id] = url.hostname.toLowerCase().match(/^([a-z0-9][a-z0-9-]*)\.jobs\.personio\.(com|de)$/) ?? [];
  return id && !NON_COMPANY_SUBDOMAINS.has(id) ? id : null;
}

// nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/... -> "nvidia.wd5/NVIDIAExternalCareerSite"
function workdayBoard(url: URL): string | null {
  const [, host, dataCentre] = url.hostname.toLowerCase().match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/) ?? [];
  if (!host || !dataCentre) return null;
  const segments = url.pathname.split("/").filter((s) => s !== "");
  const site = /^[a-z]{2}(-[a-z]{2})?$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
  if (!site || !/^[A-Za-z0-9_-]+$/.test(site) || site.toLowerCase() === "wday") return null;
  return `${host}.${dataCentre}/${site}`;
}

// The boards captured in the snapshot, on every job board. verifyCandidates names the ones it keeps.
async function discoverCandidates(indexId: string, sources = SOURCES): Promise<CompanyCandidate[]> {
  const seen = new Set<string>();
  const candidates: CompanyCandidate[] = [];
  const failedBlocks: { source: (typeof SOURCES)[number]; block: Block }[] = [];

  const addCandidates = (urls: string[], { jobBoard, extract }: (typeof SOURCES)[number]) => {
    for (const url of urls) {
      let boardId: string | null;
      try {
        boardId = extract(new URL(url));
      } catch {
        continue;
      }
      if (!boardId || isPrivateBoard(jobBoard, boardId)) continue;

      const key = `${jobBoard}:${boardId.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      candidates.push({
        job_board: jobBoard,
        company_board_id: boardId,
      });
    }
  };

  const blocks = await loadBlocks(indexId);
  for (const source of sources) {
    const prefix = surtPrefix(source.query);
    for (const block of blocksFor(blocks, prefix)) {
      const urls = await readBlock(indexId, block, prefix);
      if (urls === null) failedBlocks.push({ source, block });
      else addCandidates(urls, source);
    }
  }

  // Requests fail in bursts, so blocks that failed every attempt get one more go at the end.
  let recovered = 0;
  for (const { source, block } of failedBlocks) {
    const urls = await readBlock(indexId, block, surtPrefix(source.query));
    if (urls === null) continue;
    recovered++;
    addCandidates(urls, source);
  }
  // The snapshot isn't recorded as processed, so the queue's retry, or next week's run, searches it again.
  if (recovered < failedBlocks.length)
    throw new Error(`${indexId}: ${failedBlocks.length - recovered} of ${failedBlocks.length} failed blocks still failed on retry`);

  return candidates;
}

// Verify by seeing if the API correctly returns jobs
// Boards that failed for a passing reason, mostly rate limiting, are tried once more at the end: the snapshot isn't
// searched again.
export async function verifyCandidates(
  candidates: CompanyCandidate[],
  fetch: typeof fetchJobs = fetchJobs,
  delayMs = VERIFY_DELAY_MS,
  retryPauseMs = VERIFY_RETRY_PAUSE_MS,
) {
  const kept: VerifiedCompany[] = [];
  const retry: CompanyCandidate[] = [];
  let skipped = 0;
  const keep = (candidate: CompanyCandidate, result: FetchJobsResult) => {
    if (!result.ok || !result.jobs.some((job) => job.country === "Australia")) return;
    const name = companyNameFor(candidate, result);
    kept.push({ ...candidate, name, intermediary: isIntermediary(name) });
  };

  await verifyEach(candidates, fetch, delayMs, (candidate, result) => {
    if (result.ok) keep(candidate, result);
    else if (isTransientFailure(result)) retry.push(candidate);
    else skipped++;
  });

  if (retry.length > 0) {
    console.log(`${retry.length} boards failed for a passing reason, trying them again`);
    await sleep(retryPauseMs);
    await verifyEach(retry, fetch, delayMs, (candidate, result) => {
      if (!result.ok) skipped++;
      else keep(candidate, result);
    });
  }

  return { kept, skipped };
}

// Fetches each candidate's jobs, one board at a time per job board, delayMs apart.
async function verifyEach(
  candidates: CompanyCandidate[],
  fetch: typeof fetchJobs,
  delayMs: number,
  onResult: (candidate: CompanyCandidate, result: Awaited<ReturnType<typeof fetchJobs>>) => void,
) {
  const byBoard = new Map<JobBoard, CompanyCandidate[]>();
  for (const candidate of candidates) {
    byBoard.set(candidate.job_board, [...(byBoard.get(candidate.job_board) ?? []), candidate]);
  }

  await Promise.all(
    [...byBoard.values()].map(async (boardCandidates) => {
      let lastStartedAt = 0;
      for (const candidate of boardCandidates) {
        // VERIFY_DELAY_MS from one request's start to the next, not on top of each request.
        const wait = lastStartedAt + delayMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastStartedAt = Date.now();

        // Behind the nightly sync's requests to the same host, so the two together don't get rate limited.
        const { job_board, company_board_id } = candidate;
        onResult(candidate, await withHostLock(companyHost(job_board, company_board_id), () => fetch(job_board, company_board_id)));
      }
    }),
  );
}

interface DiscoveryResult {
  indexId: string;
  skippedAsProcessed: boolean; // the newest snapshot was already searched
  discovered: number; // boards in the snapshot not already in companies
  kept: number; // with an Australian job
  skipped: number; // fetch failed
  inserted: number;
}

// Searches Common Crawl's newest snapshot for job boards, once per snapshot
export async function discoverCompanies(): Promise<DiscoveryResult> {
  const indexId = await getNewestIndexId();
  const lastProcessed = await getSetting<string>(LAST_CC_INDEX);
  if (lastProcessed === indexId) {
    console.log(`Common Crawl's newest index ${indexId} was already processed, nothing to discover`);
    return {
      indexId,
      skippedAsProcessed: true,
      discovered: 0,
      kept: 0,
      skipped: 0,
      inserted: 0,
    };
  }

  const saved = await loadSavedBoards();
  const candidates = (await discoverCandidates(indexId)).filter((c) => !saved.has(`${c.job_board}:${c.company_board_id.toLowerCase()}`));
  console.log(`${indexId}: ${candidates.length} boards not in companies yet, verifying`);
  const { kept, skipped } = await verifyCandidates(candidates);
  const { inserted, failedBatches, failedRows } = await upsertCompanies(kept);
  if (failedBatches > 0) throw new Error(`${indexId}: ${failedRows} of ${kept.length} verified boards failed to save`);

  await setSetting(LAST_CC_INDEX, indexId);
  console.log(`${indexId}: ${candidates.length} discovered, ${kept.length} with an Australian job, ${skipped} skipped, ${inserted} new`);
  return {
    indexId,
    skippedAsProcessed: false,
    discovered: candidates.length,
    kept: kept.length,
    skipped,
    inserted,
  };
}

// The board ids in urls captured from jobBoard's sources, as discovery reads them.
export function boardIdsIn(jobBoard: JobBoard, urls: string[]): string[] {
  const ids = new Set<string>();
  for (const source of SOURCES.filter((s) => s.jobBoard === jobBoard)) {
    for (const url of urls) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        continue;
      }
      if (!matchesQuery(parsed, source.query)) continue;
      const id = source.extract(parsed);
      if (id && !isPrivateBoard(jobBoard, id)) ids.add(id);
    }
  }
  return [...ids];
}

// Careers sites we read from their own API, one employer each: a link to one is that employer's board. Discovery
// doesn't search for them.
const CAREERS_SITES: typeof SOURCES = [
  { query: "lifeattiktok.com/*", jobBoard: "tiktok", extract: () => "tiktok" },
  { query: "www.lifeattiktok.com/*", jobBoard: "tiktok", extract: () => "tiktok" },
  { query: "careers.tiktok.com/*", jobBoard: "tiktok", extract: () => "tiktok" },
  { query: "careers.pageuppeople.com/*", jobBoard: "pageup", extract: pageUpBoard }, // /{client}/{site}/en/listing/
  { query: "*.oraclecloud.com", jobBoard: "oracle", extract: oracleBoard }, // {pod}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/{site}
];

// ebuu.fa.ap1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/72523 -> "ebuu.fa.ap1/CX".
function oracleBoard(url: URL): string | null {
  const pod = url.hostname.toLowerCase().replace(/\.oraclecloud\.com$/, "");
  const site = url.pathname.match(/^\/hcmUI\/CandidateExperience\/[a-z-]+\/sites\/([A-Za-z0-9_]+)(\/|$)/i)?.[1];
  return site && /^[a-z0-9-]+(\.[a-z0-9-]+){1,3}$/.test(pod) ? `${pod}/${site}` : null;
}

// careers.pageuppeople.com/513/cw/en/job/699913/programs-manager -> "513/cw". Its test sites ("/513/uat/") aren't boards.
function pageUpBoard(url: URL): string | null {
  const [client, site] = url.pathname.split("/").filter(Boolean);
  if (!client || !site || !/^\d+$/.test(client) || !/^[a-z0-9]+$/i.test(site)) return null;
  if (/^(uat|cwuat|ciuat|ci|uatinternal|testint|staging)$/i.test(site)) return null;
  return `${client}/${site.toLowerCase()}`;
}

// The board a link is on, read as discovery reads it, or null when it isn't one of our boards' public pages.
export function boardOf(url: string): { jobBoard: JobBoard; boardId: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  for (const source of [...SOURCES, ...CAREERS_SITES]) {
    if (!matchesQuery(parsed, source.query)) continue;
    const id = source.extract(parsed);
    if (id && !isPrivateBoard(source.jobBoard, id)) return { jobBoard: source.jobBoard, boardId: id };
  }
  return null;
}

function matchesQuery(url: URL, query: string): boolean {
  const host = url.hostname.toLowerCase();
  if (query.startsWith("*.")) return host.endsWith(query.slice(1));
  const [queryHost, ...path] = query.replace(/\/\*$/, "").split("/");
  return host === queryHost && url.pathname.startsWith(`/${path.join("/")}`);
}
