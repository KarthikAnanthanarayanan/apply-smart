import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import {
  loadSavedBoards,
  upsertCompanies,
} from "../../../../database/queries/companies.js";
import {
  crawlSearched,
  saveCrawlRun,
} from "../../../../database/queries/crawlRuns.js";
import { fetchJobs } from "../boards/index.js";
import type { JobBoard } from "../boards/shared/http.js";
import {
  isTransientFailure,
  type FetchJobsResult,
} from "../boards/shared/http.js";
import { companyHost, withHostLock } from "../ingest/ingestJobs.js";
import { errorMessage } from "../../shared/errors.js";
import { companyNameFor } from "../companyNames.js";
import {
  CC_INDEXES_URL,
  COMMON_CRAWL,
  FILE_EXTENSION,
  NON_COMPANY_SEGMENTS,
  NON_COMPANY_SUBDOMAINS,
  PRIVATE_BOARD,
  SOURCES,
  VALID_SEGMENT,
  VERIFY,
} from "./discoverySettings.js";

// Every candidate that's not verified yet
interface CompanyCandidate {
  job_board: JobBoard;
  company_board_id: string;
}

// Only after result is Aus do we extract the name and populate this
interface VerifiedCompany extends CompanyCandidate {
  name: string;
}

// Check whether its private board (e.g. jobs for workday themselves)
export function isPrivateBoard(boardId: string): boolean {
  return PRIVATE_BOARD.test(boardId.split("/").pop()!);
}

// Type of what ccGet returns
type CcResult =
  | { ok: true; body: Buffer }
  | { ok: false; status: number | null; reason: string };

let lastCcRequestEndedAt = 0; // global variable for timing for rate-limits

// Sends a GET request to CC with ratelimits
async function ccGet(url: string, range?: string): Promise<CcResult> {
  let failure = {
    ok: false as const,
    status: null as number | null,
    reason: "not tried",
  };
  for (let attempt = 1; attempt <= COMMON_CRAWL.maxAttempts; attempt++) {
    if (attempt > 1) {
      console.warn(`Common Crawl ${failure.reason}, retrying: ${url}`);
      await sleep(COMMON_CRAWL.retryDelayMs * 2 ** (attempt - 2)); // expo backoff in case it takes too long (latency not an issue here)
    }
    const wait = lastCcRequestEndedAt + COMMON_CRAWL.delayMs - Date.now();
    if (wait > 0) await sleep(wait);

    try {
      const res = await fetch(url, {
        headers: range ? { Range: `bytes=${range}` } : {},
        signal: AbortSignal.timeout(COMMON_CRAWL.timeoutMs),
      });
      if (res.ok)
        return { ok: true, body: Buffer.from(await res.arrayBuffer()) };
      await res.body?.cancel();
      failure = {
        ok: false,
        status: res.status,
        reason: `HTTP ${res.status} ${res.statusText}`,
      };
      // Only for non-busy / rate-limit errors do u return error
      if (res.status !== 429 && res.status < 500) return failure;
    } catch (err) {
      failure = { ok: false, status: null, reason: errorMessage(err) };
    } finally {
      lastCcRequestEndedAt = Date.now();
    }
  }
  return failure;
}

// The id of Common Crawl's newest snapshot (e.g. last time the bot had scraped the web)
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

// A snapshot's metadata / info to be saved a chunk of data containing multiple jobs
interface Block {
  key: string; // where the chunk starts
  file: string;
  offset: number;
  length: number;
}

// For downloading every single piece of data across the web, not just job boards
async function loadBlocks(indexId: string): Promise<Block[]> {
  const res = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/cluster.idx`);
  if (!res.ok)
    throw new Error(`${indexId}: could not fetch cluster.idx: ${res.reason}`);
  return res.body
    .toString()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [keyAndTime, file, offset, length] = line.split("\t");
      return {
        key: keyAndTime!.split(" ")[0]!, // first URL in the chunk, reversed host: "com,workable,apply)/acme"
        file: file!, // index file the chunk lives in: "cdx-00187.gz"
        offset: Number(offset), // byte position the chunk starts at in that file: 123456
        length: Number(length), // how many bytes the chunk is: 250267
      };
    });
}

// "apply.workable.com/*" -> "com,workable,apply)/"
// FOR VALIDATIOn purposes as CC returns links but searches using normal prefixes
function surtPrefix(query: string): string {
  const reverse = (host: string) => host.split(".").reverse().join(",");
  return query.startsWith("*.")
    ? `${reverse(query.slice(2))},`
    : `${reverse(query.replace(/\/\*$/, ""))})/`;
}

// Every source's prefix with its job board, so a block's lines are checked against all of them at once.
const PREFIXES = SOURCES.map((s) => ({ prefix: surtPrefix(s.query), jobBoard: s.jobBoard }));

// The blocks that can hold keys starting with prefix: the one the prefix starts in, then each block starting with it.
function blocksFor(blocks: Block[], prefix: string): Block[] {
  const first = blocks.findIndex((block) => block.key >= prefix);
  if (first === -1) return blocks.slice(-1); // slice the last page (blocks is already sorted by SURT key)
  let end = first;
  while (end < blocks.length && blocks[end]!.key.startsWith(prefix)) end++;
  return blocks.slice(Math.max(first - 1, 0), end); // include prevous block as well for spillover URLs
}

// Returns URls from each block that start with any source's prefix, with that source's job board
export async function readBlock(indexId: string, block: Block): Promise<{ jobBoard: JobBoard; url: string }[] | null> {
  const res = await ccGet(
    `${CC_INDEXES_URL}/${indexId}/indexes/${block.file}`,
    `${block.offset}-${block.offset + block.length - 1}`,
  );
  if (!res.ok) {
    console.warn(
      `${indexId} ${block.file}@${block.offset}: ${res.reason}, skipped`,
    );
    return null;
  }

  // Converts URLs from bytes to strings
  let lines: string[];
  try {
    lines = gunzipSync(res.body).toString().split("\n");
  } catch (err) {
    console.warn(
      `${indexId} ${block.file}@${block.offset}: ${errorMessage(err)}, skipped`,
    );
    return null;
  }

  // Each line: <key> <timestamp> {json with url}
  // Keeps only job board URLs and parses using JSON
  const found: { jobBoard: JobBoard; url: string }[] = [];
  for (const line of lines) {
    const source = PREFIXES.find((p) => line.startsWith(p.prefix));
    if (!source) continue;
    try {
      const url: unknown = JSON.parse(line.slice(line.indexOf("{"))).url;
      if (typeof url === "string") found.push({ jobBoard: source.jobBoard, url });
    } catch {
      continue;
    }
  }
  return found;
}

// The board id in a URL captured from jobBoard's sources, or null when it isn't a company's board:
//   boards.greenhouse.io/acme/jobs/1, boards.greenhouse.io/embed/job_board?for=acme -> "acme"
//   jobs.eu.lever.co/acme -> "eu/acme" (the EU instance, from the hostname)
//   acme.teamtailor.com, acme.bamboohr.com -> "acme"
//   ats.rippling.com/en-AU/acme/jobs/123 -> "acme" (after any locale)
//   clientapps.jobadder.com/10107/acme/1136391/nurse -> "10107/acme"
//   nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/... -> "nvidia.wd5/NVIDIAExternalCareerSite"
function boardIdFrom(jobBoard: JobBoard, url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter((s) => s !== "");

  if (jobBoard === "teamtailor" || jobBoard === "bamboohr") {
    const labels = host.split(".");
    const id = labels[0]!;
    return labels.length === 3 &&
      /^[a-z0-9][a-z0-9-]*$/.test(id) &&
      !NON_COMPANY_SUBDOMAINS.has(id)
      ? id
      : null;
  }

  if (jobBoard === "workday") {
    const [, tenant, dataCentre] =
      host.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/) ?? [];
    const site = /^[a-z]{2}(-[a-z]{2})?$/i.test(segments[0] ?? "")
      ? segments[1]
      : segments[0];
    if (
      !tenant ||
      !site ||
      !/^[A-Za-z0-9_-]+$/.test(site) ||
      site.toLowerCase() === "wday"
    )
      return null;
    return `${tenant}.${dataCentre}/${site}`;
  }

  let segment: string | undefined = segments[0];
  let prefix = "";
  if (jobBoard === "rippling") {
    if (/^[a-z]{2}(-[a-z0-9]{2,3})?$/i.test(segment ?? ""))
      segment = segments[1];
  } else if (jobBoard === "jobadder") {
    if (!segment || !/^\d+$/.test(segment)) return null;
    prefix = `${segment}/`;
    segment = segments[1];
  } else if (segment === "embed") {
    segment = url.searchParams.get("for") ?? undefined;
  }
  if (jobBoard === "lever" && host.includes(".eu.")) prefix = "eu/";
  if (!segment) return null;

  let id: string;
  try {
    id = decodeURIComponent(segment).trim().toLowerCase();
  } catch {
    return null;
  }
  if (
    !VALID_SEGMENT.test(id) ||
    NON_COMPANY_SEGMENTS.has(id) ||
    FILE_EXTENSION.test(id)
  )
    return null;
  if (jobBoard === "jobadder" && /^\d+$/.test(id)) return null;
  return prefix + id;
}

// The boards captured in the snapshot, on every job board. verifyCandidates names the ones it keeps.
async function discoverCandidates(
  indexId: string,
): Promise<CompanyCandidate[]> {
  const seen = new Set<string>();
  const candidates: CompanyCandidate[] = [];
  const failedBlocks: Block[] = [];

  const addCandidates = (found: { jobBoard: JobBoard; url: string }[]) => {
    for (const { jobBoard, url } of found) {
      for (const boardId of boardIdsIn(jobBoard, [url])) {
        const key = `${jobBoard}:${boardId.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ job_board: jobBoard, company_board_id: boardId });
      }
    }
  };

  // Each block any source needs, read once even when sources share it.
  const blocks = await loadBlocks(indexId);
  for (const block of new Set(PREFIXES.flatMap((p) => blocksFor(blocks, p.prefix)))) {
    const found = await readBlock(indexId, block);
    if (found === null) failedBlocks.push(block);
    else addCandidates(found);
  }

  // Requests fail in bursts, so blocks that failed every attempt get one more go at the end.
  let recovered = 0;
  for (const block of failedBlocks) {
    const found = await readBlock(indexId, block);
    if (found === null) continue;
    recovered++;
    addCandidates(found);
  }
  // The snapshot isn't recorded as processed, so the queue's retry, or next week's run, searches it again.
  if (recovered < failedBlocks.length)
    throw new Error(
      `${indexId}: ${failedBlocks.length - recovered} of ${failedBlocks.length} failed blocks still failed on retry`,
    );

  return candidates;
}

// Verify by seeing if the API correctly returns jobs
// Boards that failed for a passing reason, mostly rate limiting, are tried once more at the end: the snapshot isn't
// searched again.
export async function verifyCandidates(
  candidates: CompanyCandidate[],
  fetch: typeof fetchJobs = fetchJobs,
  delayMs = VERIFY.delayMs,
  retryPauseMs = VERIFY.retryPauseMs,
) {
  const kept: VerifiedCompany[] = [];
  const retry: CompanyCandidate[] = [];
  let skipped = 0;
  const keep = (candidate: CompanyCandidate, result: FetchJobsResult) => {
    if (!result.ok || !result.jobs.some((job) => job.country === "Australia"))
      return;
    kept.push({ ...candidate, name: companyNameFor(candidate, result) });
  };

  await verifyEach(candidates, fetch, delayMs, (candidate, result) => {
    if (result.ok) keep(candidate, result);
    else if (isTransientFailure(result)) retry.push(candidate);
    else skipped++;
  });

  if (retry.length > 0) {
    console.log(
      `${retry.length} boards failed for a passing reason, trying them again`,
    );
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
  onResult: (
    candidate: CompanyCandidate,
    result: Awaited<ReturnType<typeof fetchJobs>>,
  ) => void,
) {
  const byBoard = new Map<JobBoard, CompanyCandidate[]>();
  for (const candidate of candidates) {
    byBoard.set(candidate.job_board, [
      ...(byBoard.get(candidate.job_board) ?? []),
      candidate,
    ]);
  }

  await Promise.all(
    [...byBoard.values()].map(async (boardCandidates) => {
      let lastStartedAt = 0;
      for (const candidate of boardCandidates) {
        // VERIFY.delayMs from one request's start to the next, not on top of each request.
        const wait = lastStartedAt + delayMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastStartedAt = Date.now();

        // Behind the nightly sync's requests to the same host, so the two together don't get rate limited.
        const { job_board, company_board_id } = candidate;
        onResult(
          candidate,
          await withHostLock(companyHost(job_board, company_board_id), () =>
            fetch(job_board, company_board_id),
          ),
        );
      }
    }),
  );
}

interface DiscoveryResult {
  indexId: string;
  discovered: number; // boards in the snapshot not already in companies
  kept: number; // with an Australian job
  skipped: number; // fetch failed
  inserted: number;
}

// Searches Common Crawl's newest snapshot for job boards and saves those with an Australian job. Returns null without
// querying the index when a run already finished searching that snapshot (crawl_runs): Common Crawl publishes about
// monthly and discovery runs weekly. Boards already in companies are left out before anything is fetched.
export async function discoverCompanies(): Promise<DiscoveryResult | null> {
  const indexId = await getNewestIndexId();
  if (await crawlSearched(indexId)) {
    console.log(`${indexId}: already searched, waiting for a newer snapshot`);
    return null;
  }
  const saved = await loadSavedBoards();
  const candidates = (await discoverCandidates(indexId)).filter(
    (c) => !saved.has(`${c.job_board}:${c.company_board_id.toLowerCase()}`),
  );
  console.log(
    `${indexId}: ${candidates.length} boards not in companies yet, verifying`,
  );
  const { kept, skipped } = await verifyCandidates(candidates);
  const { inserted, failedBatches, failedRows } = await upsertCompanies(kept);
  if (failedBatches > 0)
    throw new Error(
      `${indexId}: ${failedRows} of ${kept.length} verified boards failed to save`,
    );

  await saveCrawlRun({
    index_id: indexId,
    discovered: candidates.length,
    inserted,
  });
  console.log(
    `${indexId}: ${candidates.length} discovered, ${kept.length} with an Australian job, ${skipped} skipped, ${inserted} new`,
  );
  return {
    indexId,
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
      const id = boardIdFrom(jobBoard, parsed);
      if (id && !isPrivateBoard(id)) ids.add(id);
    }
  }
  return [...ids];
}

function matchesQuery(url: URL, query: string): boolean {
  const host = url.hostname.toLowerCase();
  if (query.startsWith("*.")) return host.endsWith(query.slice(1));
  const [queryHost, ...path] = query.replace(/\/\*$/, "").split("/");
  return host === queryHost && url.pathname.startsWith(`/${path.join("/")}`);
}
