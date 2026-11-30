import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { supabase } from "../../../../database/queries/client.js";
import {
  getSetting,
  LAST_CC_INDEX,
  setSetting,
} from "../../../../database/queries/settings.js";
import { fetchJobs, type JobBoard } from "../../services/ats/index.js";
import { isTransientFailure } from "../../services/ats/shared/http.js";
import { companyHost, withHostLock } from "../ingest/ingestJobs.js";
import { errorMessage } from "../../errors.js";

interface CompanyCandidate {
  name: string;
  job_board: JobBoard;
  company_board_id: string;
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
  { query: "jobs.ashbyhq.com/*", jobBoard: "ashby", extract: firstPathSegment },
  {
    query: "apply.workable.com/*",
    jobBoard: "workable",
    extract: firstPathSegment,
  }, // apply.workable.com/{token}
  { query: "*.teamtailor.com", jobBoard: "teamtailor", extract: subdomain }, // {token}.teamtailor.com
  { query: "*.bamboohr.com", jobBoard: "bamboohr", extract: subdomain }, // {token}.bamboohr.com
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
]);
const VALID_SEGMENT = /^[a-z0-9][a-z0-9 ._-]*$/;
const FILE_EXTENSION =
  /\.(txt|xml|ico|js|css|map|png|jpe?g|gif|svg|webp|json|html?|php)$/;

const CC_DELAY_MS = 1_000;
const CC_RETRY_DELAY_MS = 5_000;
const CC_MAX_ATTEMPTS = 5; // a failed block loses every board in it.
const CC_TIMEOUT_MS = 120_000; // cluster.idx is about 100MB
const VERIFY_DELAY_MS = 1_000;
const VERIFY_RETRY_PAUSE_MS = 60_000; // before boards that failed for a passing reason are tried again
const UPSERT_BATCH_SIZE = 50;
const PAGE_SIZE = 1_000; // companies read per page

type CcResult =
  | { ok: true; body: Buffer }
  | { ok: false; status: number | null; reason: string };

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
  if (!res.ok)
    throw new Error(`${indexId}: could not fetch cluster.idx: ${res.reason}`);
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
  return query.startsWith("*.")
    ? `${reverse(query.slice(2))},`
    : `${reverse(query.replace(/\/\*$/, ""))})/`;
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
async function readBlock(
  indexId: string,
  block: Block,
  prefix: string,
): Promise<string[] | null> {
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

  // Each line: "<key> <timestamp> {json with url}"
  const urls: string[] = [];
  for (const line of gunzipSync(res.body).toString().split("\n")) {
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

// acme.teamtailor.com -> "acme"
function subdomain(url: URL): string | null {
  const labels = url.hostname.toLowerCase().split(".");
  if (labels.length !== 3) return null;
  const id = labels[0]!;
  return /^[a-z0-9][a-z0-9-]*$/.test(id) && !NON_COMPANY_SUBDOMAINS.has(id)
    ? id
    : null;
}

// nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/... -> "nvidia.wd5/NVIDIAExternalCareerSite"
function workdayBoard(url: URL): string | null {
  const [, host, dataCentre] =
    url.hostname
      .toLowerCase()
      .match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/) ?? [];
  if (!host || !dataCentre) return null;
  const segments = url.pathname.split("/").filter((s) => s !== "");
  const site = /^[a-z]{2}(-[a-z]{2})?$/i.test(segments[0] ?? "")
    ? segments[1]
    : segments[0];
  if (!site || !/^[A-Za-z0-9_-]+$/.test(site) || site.toLowerCase() === "wday")
    return null;
  return `${host}.${dataCentre}/${site}`;
}

// Get the company name and details across different job boards.
async function discoverCandidates(
  indexId: string,
): Promise<CompanyCandidate[]> {
  const seen = new Set<string>();
  const candidates: CompanyCandidate[] = [];
  const failedBlocks: { source: (typeof SOURCES)[number]; block: Block }[] = [];

  const addCandidates = (
    urls: string[],
    { jobBoard, extract }: (typeof SOURCES)[number],
  ) => {
    for (const url of urls) {
      let boardId: string | null;
      try {
        boardId = extract(new URL(url));
      } catch {
        continue;
      }
      if (!boardId) continue;

      const key = `${jobBoard}:${boardId.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      candidates.push({
        name: boardId,
        job_board: jobBoard,
        company_board_id: boardId,
      });
    }
  };

  const blocks = await loadBlocks(indexId);
  for (const source of SOURCES) {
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
  delayMs = VERIFY_DELAY_MS,
  retryPauseMs = VERIFY_RETRY_PAUSE_MS,
) {
  const kept: CompanyCandidate[] = [];
  const retry: CompanyCandidate[] = [];
  let skipped = 0;

  await verifyEach(candidates, fetch, delayMs, (candidate, result) => {
    if (result.ok) {
      if (result.jobs.some((job) => job.country === "Australia")) kept.push(candidate);
    } else if (isTransientFailure(result)) retry.push(candidate);
    else skipped++;
  });

  if (retry.length > 0) {
    console.log(`${retry.length} boards failed for a passing reason, trying them again`);
    await sleep(retryPauseMs);
    await verifyEach(retry, fetch, delayMs, (candidate, result) => {
      if (!result.ok) skipped++;
      else if (result.jobs.some((job) => job.country === "Australia")) kept.push(candidate);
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
    byBoard.set(candidate.job_board, [
      ...(byBoard.get(candidate.job_board) ?? []),
      candidate,
    ]);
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

// "job_board:company_board_id" of every saved company, so discovery doesn't verify them again.
async function loadSavedBoards(): Promise<Set<string>> {
  const saved = new Set<string>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("companies")
      .select("job_board, company_board_id")
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load companies: ${error.message}`);
    for (const row of data)
      saved.add(
        `${row.job_board}:${String(row.company_board_id).toLowerCase()}`,
      );
    if (data.length < PAGE_SIZE) break;
  }
  return saved;
}

// Persist to the db in batches.
async function upsertCompanies(companies: CompanyCandidate[]) {
  let inserted = 0;
  let failedBatches = 0;
  let failedRows = 0;

  for (let start = 0; start < companies.length; start += UPSERT_BATCH_SIZE) {
    const batch = companies.slice(start, start + UPSERT_BATCH_SIZE);
    const batchLabel = `rows ${start + 1}-${start + batch.length}`;

    const { data, error } = await supabase
      .from("companies")
      .upsert(batch, {
        onConflict: "job_board,company_board_id",
        ignoreDuplicates: true,
      })
      .select("id");

    if (error) {
      failedBatches++;
      failedRows += batch.length;
      console.error(`Upsert ${batchLabel} failed: ${error.message}`);
      continue;
    }
    inserted += data.length;
  }

  return { inserted, failedBatches, failedRows };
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
    console.log(
      `Common Crawl's newest index ${indexId} was already processed, nothing to discover`,
    );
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

  await setSetting(LAST_CC_INDEX, indexId);
  console.log(
    `${indexId}: ${candidates.length} discovered, ${kept.length} with an Australian job, ${skipped} skipped, ${inserted} new`,
  );
  return {
    indexId,
    skippedAsProcessed: false,
    discovered: candidates.length,
    kept: kept.length,
    skipped,
    inserted,
  };
}
