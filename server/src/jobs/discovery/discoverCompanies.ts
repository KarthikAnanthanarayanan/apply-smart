import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { loadSavedBoards, upsertCompanies } from "../../../../database/queries/companies.js";
import { crawlSearched, saveCrawlRun } from "../../../../database/queries/crawlRuns.js";
import { fetchJobs } from "../boards/index.js";
import { isTransientFailure, type JobBoard } from "../boards/shared/http.js";
import { withBoardTurn } from "../boards/shared/boardTurn.js";
import { errorMessage } from "../../shared/errors.js";
import { normaliseCompanyName } from "../companyNames.js";

// For getting latest snapshot
const CC_INDEXES_URL = "https://data.commoncrawl.org/cc-index/collections";

// What to search in common crawl, as the prefix CC's index keys start with ("apply.workable.com/*" ->
// "com,workable,apply)/"): CC returns links but searches using normal prefixes. boardIdFrom reads the board id out of
// each captured URL.
const SOURCE_PREFIXES = (
  [
    // Two different domains for greenhouse for each (normal vs EU)
    { query: "boards.greenhouse.io/*", jobBoard: "greenhouse" },
    { query: "job-boards.greenhouse.io/*", jobBoard: "greenhouse" },
    { query: "boards.eu.greenhouse.io/*", jobBoard: "greenhouse" },
    { query: "job-boards.eu.greenhouse.io/*", jobBoard: "greenhouse" },
    // Again, normal vs EU for lever
    { query: "jobs.lever.co/*", jobBoard: "lever" },
    { query: "jobs.eu.lever.co/*", jobBoard: "lever" },
    { query: "jobs.ashbyhq.com/*", jobBoard: "ashby" },
    { query: "apply.workable.com/*", jobBoard: "workable" },
    { query: "*.teamtailor.com", jobBoard: "teamtailor" },
    { query: "*.bamboohr.com", jobBoard: "bamboohr" },
    // SmartRecruiters' company careers pages; its other host, jobs.smartrecruiters.com, is single job ads
    { query: "careers.smartrecruiters.com/*", jobBoard: "smartrecruiters" },
    { query: "ats.rippling.com/*", jobBoard: "rippling" },
    { query: "clientapps.jobadder.com/*", jobBoard: "jobadder" },
    { query: "*.myworkdayjobs.com", jobBoard: "workday" },
  ] as const
).map(({ query, jobBoard }) => {
  const reversed = query.replace(/^\*\./, "").replace(/\/\*$/, "").split(".").reverse().join(",");
  return { jobBoard, prefix: query.startsWith("*.") ? `${reversed},` : `${reversed})/` };
});

// Ensure that incorrect subdomains are blocked (like help.bamboohr.com)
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
  "careers", // probably the vendor's own hiring board so don't include it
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

// Ensure that wrong paths are blocked (like jobs.lever/static)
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

let lastCcRequestEndedAt = 0; // global variable for timing for rate-limits

// Sends a GET request to CC with ratelimits: a second between requests, and up to 5 attempts
async function ccGet(url: string, range?: string): Promise<{ ok: true; body: Buffer } | { ok: false; reason: string }> {
  let reason = "not tried";
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (attempt > 1) {
      console.warn(`Common Crawl ${reason}, retrying: ${url}`);
      await sleep(5_000 * 2 ** (attempt - 2)); // expo backoff in case it takes too long (latency not an issue here)
    }
    const wait = lastCcRequestEndedAt + 1_000 - Date.now();
    if (wait > 0) await sleep(wait);

    try {
      const res = await fetch(url, {
        headers: range ? { Range: `bytes=${range}` } : {},
        signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) return { ok: true, body: Buffer.from(await res.arrayBuffer()) };
      await res.body?.cancel();
      reason = `HTTP ${res.status} ${res.statusText}`;
      // Only for non-busy / rate-limit errors do u return error
      if (res.status !== 429 && res.status < 500) return { ok: false, reason };
    } catch (err) {
      reason = errorMessage(err);
    } finally {
      lastCcRequestEndedAt = Date.now();
    }
  }
  return { ok: false, reason };
}

// Returns URls from a block (a chunk of the index holding many URLs) that start with any source's prefix, with that
// source's job board
export async function readBlock(
  indexId: string,
  block: { file: string; offset: number; length: number },
): Promise<{ jobBoard: JobBoard; url: string }[] | null> {
  const res = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/${block.file}`, `${block.offset}-${block.offset + block.length - 1}`);
  if (!res.ok) {
    console.warn(`${indexId} ${block.file}@${block.offset}: ${res.reason}, skipped`);
    return null;
  }

  // Converts URLs from bytes to strings
  let lines: string[];
  try {
    lines = gunzipSync(res.body).toString().split("\n");
  } catch (err) {
    console.warn(`${indexId} ${block.file}@${block.offset}: ${errorMessage(err)}, skipped`);
    return null;
  }

  // Each line: <key> <timestamp> {json with url}
  // Keeps only job board URLs and parses using JSON
  const found: { jobBoard: JobBoard; url: string }[] = [];
  for (const line of lines) {
    const source = SOURCE_PREFIXES.find((s) => line.startsWith(s.prefix));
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

// Verify every candidate board (job_board, company_board_id).
export async function verifyCandidates(candidates: { job_board: JobBoard; company_board_id: string }[]) {
  const kept: { job_board: JobBoard; company_board_id: string; name: string; logo_path: string | null }[] = [];
  let skipped = 0;
  let toFetch = candidates;
  for (let pass = 1; pass <= 2 && toFetch.length > 0; pass++) {
    if (pass === 2) {
      console.log(`${toFetch.length} boards failed for a passing reason, trying them again`);
      await sleep(60_000);
    }

    const retry: typeof candidates = [];
    await Promise.all(
      toFetch.map(async (candidate) => {
        const { job_board, company_board_id } = candidate;
        const result = await withBoardTurn(job_board, () => fetchJobs(job_board, company_board_id));
        if (pass === 1 && !result.ok && isTransientFailure(result)) retry.push(candidate);
        else if (!result.ok) skipped++;
        else if (result.jobs.some((job) => job.country === "Australia")) {
          // Named by the board, else by its board id tidied: "fulton_hogan" -> "Fulton Hogan",
          // "nvidia.wd5/NVIDIAExternalCareerSite" -> "Nvidia".
          const tidied = (job_board === "workday" ? company_board_id.split(".")[0]! : company_board_id)
            .replace(/[-_]+/g, " ")
            .trim()
            .split(/\s+/)
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(" ");
          const name = (result.companyName && normaliseCompanyName(result.companyName)) || tidied;
          // The board's own logo, when the name's page gave one that fits logo_path's 200 characters.
          kept.push({ ...candidate, name, logo_path: result.logoUrl && result.logoUrl.length <= 200 ? result.logoUrl : null });
        }
      }),
    );
    toFetch = retry;
  }
  return { kept, skipped };
}

// Discovers new companies and saves to db
export async function discoverCompanies(): Promise<void> {
  // The id of Common Crawl's newest snapshot (e.g. last time the bot had scraped the web)
  const indexesUrl = `${CC_INDEXES_URL}/index.html`;
  const indexes = await ccGet(indexesUrl);
  if (!indexes.ok) throw new Error(`Could not fetch ${indexesUrl}: ${indexes.reason}`);
  // Index ids are "CC-MAIN-YYYY-WW", so largest is newest.
  const indexId = (indexes.body.toString().match(/CC-MAIN-\d{4}-\d{2}/g) ?? []).sort().at(-1);
  if (!indexId) throw new Error(`No CC-MAIN-YYYY-WW index ids found in ${indexesUrl}`);
  if (await crawlSearched(indexId)) {
    // avoids wasted http calls
    console.log(`${indexId}: already searched, waiting for a newer snapshot`);
    return;
  }
  const saved = await loadSavedBoards();

  // The snapshot's blocks, for every single piece of data across the web, not just job boards
  const cluster = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/cluster.idx`);
  if (!cluster.ok) throw new Error(`${indexId}: could not fetch cluster.idx: ${cluster.reason}`);
  const blocks = cluster.body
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

  // For every source, the blocks that can hold keys starting with its prefix: the one the prefix starts in, then each
  // block starting with it -> read each block to only keep URLs that are from our sources
  const sourceBlocks = SOURCE_PREFIXES.flatMap(({ prefix }) => {
    const first = blocks.findIndex((block) => block.key >= prefix);
    if (first === -1) return blocks.slice(-1); // slice the last page (blocks is already sorted by SURT key)
    let end = first;
    while (end < blocks.length && blocks[end]!.key.startsWith(prefix)) end++;
    return blocks.slice(Math.max(first - 1, 0), end); // include prevous block as well for spillover URLs
  });
  const found: { jobBoard: JobBoard; url: string }[] = [];
  const failedBlocks: typeof blocks = [];
  for (const block of new Set(sourceBlocks)) {
    const urls = await readBlock(indexId, block);
    if (urls === null) failedBlocks.push(block);
    else found.push(...urls);
  }

  // Retry reading blocks that fail one time (2 sets of expo backoff because ccGet already has it)
  let stillFailed = 0;
  for (const block of failedBlocks) {
    const urls = await readBlock(indexId, block);
    if (urls === null) stillFailed++;
    else found.push(...urls);
  }
  // The snapshot isn't recorded as processed, so the queue's retry, or next week's run, searches it again.
  if (stillFailed > 0) throw new Error(`${indexId}: ${stillFailed} of ${failedBlocks.length} failed blocks still failed on retry`);

  // Every board not saved yet, once, leaving out private boards (internal, referral or unlisted hiring: "spgi_internal",
  // "Employee_Referrals", "linkonly")
  const candidates = new Map<string, { job_board: JobBoard; company_board_id: string }>();
  const privateBoard = /internal|confidential|referral|redeploy|displaced|employees-?only|non-?compet|non-?public|hidden|link-?only/i;
  for (const { jobBoard, url } of found) {
    const boardId = boardIdFrom(jobBoard, url);
    if (!boardId || privateBoard.test(boardId.split("/").pop()!)) continue;
    const key = `${jobBoard}:${boardId.toLowerCase()}`;
    if (!candidates.has(key) && !saved.has(key)) candidates.set(key, { job_board: jobBoard, company_board_id: boardId });
  }
  console.log(`${indexId}: ${candidates.size} boards not in companies yet, verifying`);
  const { kept, skipped } = await verifyCandidates([...candidates.values()]);
  const { inserted, failedBatches, failedRows } = await upsertCompanies(kept);
  if (failedBatches > 0) throw new Error(`${indexId}: ${failedRows} of ${kept.length} verified boards failed to save`);

  await saveCrawlRun(indexId);
  console.log(`${indexId}: ${candidates.size} discovered, ${kept.length} with an Australian job, ${skipped} skipped, ${inserted} new`);
}

// Gets board id (i.e. name of company) from a URL readBlock found under one of jobBoard's sources
export function boardIdFrom(jobBoard: JobBoard, rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter((s) => s !== "");

  if (jobBoard === "teamtailor" || jobBoard === "bamboohr") {
    const labels = host.split(".");
    const id = labels[0]!;
    return labels.length === 3 && /^[a-z0-9][a-z0-9-]*$/.test(id) && !NON_COMPANY_SUBDOMAINS.has(id) ? id : null;
  }

  if (jobBoard === "workday") {
    const [, tenant, dataCentre] = host.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/) ?? [];
    const site = /^[a-z]{2}(-[a-z]{2})?$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
    if (!tenant || !site || !/^[A-Za-z0-9_-]+$/.test(site) || site.toLowerCase() === "wday") return null;
    return `${tenant}.${dataCentre}/${site}`;
  }

  let segment: string | undefined = segments[0];
  let prefix = "";
  if (jobBoard === "rippling") {
    if (/^[a-z]{2}(-[a-z0-9]{2,3})?$/i.test(segment ?? "")) segment = segments[1];
  } else if (jobBoard === "jobadder") {
    if (!segment || !/^\d+$/.test(segment)) return null;
    prefix = `${segment}/`;
    segment = segments[1];
  } else if (segment === "embed") {
    segment = url.searchParams.get("for") ?? undefined;
  }
  if ((jobBoard === "lever" || jobBoard === "greenhouse") && host.includes(".eu.")) prefix = "eu/";
  if (!segment) return null;

  let id: string;
  try {
    id = decodeURIComponent(segment).trim().toLowerCase();
  } catch {
    return null;
  }
  if (!/^[a-z0-9][a-z0-9 ._-]*$/.test(id) || NON_COMPANY_SEGMENTS.has(id)) return null;
  if (/\.(txt|xml|ico|js|css|map|png|jpe?g|gif|svg|webp|json|html?|php)$/.test(id)) return null;
  if (jobBoard === "jobadder" && /^\d+$/.test(id)) return null;
  return prefix + id;
}
