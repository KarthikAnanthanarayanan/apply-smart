import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { supabase } from "../src/queries/client.js";
import { fetchJobs, type JobBoard } from "../src/services/ats/index.js";

interface CompanyCandidate {
  name: string;
  job_board: JobBoard;
  company_board_id: string;
}

// Common Crawl's bulk host. Its URL index files are read directly rather than through index.commoncrawl.org,
// which throttles and then stops answering after about an hour of queries.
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
  "j", // Workable job links: apply.workable.com/j/{shortcode}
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
// A board missing from one crawl is often in an earlier one, so read the last few snapshots (roughly monthly).
const SNAPSHOT_COUNT = 4;
const CC_TIMEOUT_MS = 120_000; // cluster.idx is about 100MB
const VERIFY_DELAY_MS = 1_000;
const UPSERT_BATCH_SIZE = 50;
const PROGRESS_EVERY = 25;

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
      if (res.status >= 500 && attempt < CC_MAX_ATTEMPTS) {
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
        reason: err instanceof Error ? err.message : String(err),
      };
    } finally {
      lastCcRequestEndedAt = Date.now();
    }
  }
}

// Gets the IDs of the latest SNAPSHOT_COUNT snapshots from when Common Crawl crawled the web.
async function getRecentIndexIds(): Promise<string[]> {
  const url = `${CC_INDEXES_URL}/index.html`;
  const res = await ccGet(url);
  if (!res.ok) throw new Error(`Could not fetch ${url}: ${res.reason}`);
  // Index ids are "CC-MAIN-YYYY-WW", so largest is newest.
  const ids = [
    ...new Set(res.body.toString().match(/CC-MAIN-\d{4}-\d{2}/g) ?? []),
  ].sort();
  if (ids.length === 0)
    throw new Error(`No CC-MAIN-YYYY-WW index ids found in ${url}`);
  return ids.slice(-SNAPSHOT_COUNT);
}

// A snapshot's URL index is gzipped blocks in cdx-*.gz files, sorted by SURT key ("com,workable,apply)/acme").
// cluster.idx lists each block's first key with its file and byte range, so a source's captures are a run of blocks.
interface Block {
  key: string;
  file: string;
  offset: number;
  length: number;
}

async function loadBlocks(indexId: string): Promise<Block[]> {
  const res = await ccGet(`${CC_INDEXES_URL}/${indexId}/indexes/cluster.idx`);
  if (!res.ok) {
    console.warn(
      `${indexId}: cluster.idx failed (${res.reason}), snapshot skipped`,
    );
    return [];
  }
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
// (the format the Workday fetcher reads). The site keeps its case.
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
  indexIds: string[],
  boards: Set<JobBoard> | null,
): Promise<CompanyCandidate[]> {
  const seen = new Set<string>();
  const candidates: CompanyCandidate[] = [];
  const failedBlocks: {
    indexId: string;
    source: (typeof SOURCES)[number];
    block: Block;
  }[] = [];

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

  for (const indexId of indexIds) {
    const blocks = await loadBlocks(indexId);
    for (const source of SOURCES) {
      if (boards && !boards.has(source.jobBoard)) continue;
      const prefix = surtPrefix(source.query);
      const sourceBlocks = blocksFor(blocks, prefix);
      const before = candidates.length;

      for (const block of sourceBlocks) {
        const urls = await readBlock(indexId, block, prefix);
        if (urls === null) failedBlocks.push({ indexId, source, block });
        else addCandidates(urls, source);
      }
      console.log(
        `${indexId} ${source.query}: ${sourceBlocks.length} blocks, +${candidates.length - before} candidates`,
      );
    }
  }

  // Requests fail in bursts, so blocks that failed every attempt get one more go at the end.
  let recovered = 0;
  for (const { indexId, source, block } of failedBlocks) {
    const urls = await readBlock(indexId, block, surtPrefix(source.query));
    if (urls === null) continue;
    recovered++;
    addCandidates(urls, source);
  }
  if (failedBlocks.length > 0)
    console.log(
      `Retried ${failedBlocks.length} failed blocks: ${recovered} recovered, ${failedBlocks.length - recovered} lost`,
    );

  return candidates;
}

// Verify by seeing if the API correctly returns jobs, keeping only boards with at least one Australian job
// (the only ones ingestion would save jobs from). Boards are checked side by side, each one at a time,
// VERIFY_DELAY_MS apart.
async function verifyCandidates(candidates: CompanyCandidate[]) {
  const kept: CompanyCandidate[] = [];
  const verifiedByBoard = new Map<JobBoard, number>();
  let skipped = 0;
  let done = 0;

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
        const wait = lastStartedAt + VERIFY_DELAY_MS - Date.now();
        if (wait > 0) await sleep(wait);
        lastStartedAt = Date.now();

        const result = await fetchJobs(
          candidate.job_board,
          candidate.company_board_id,
          new Date().toISOString(),
        );
        if (result.ok) {
          verifiedByBoard.set(
            candidate.job_board,
            (verifiedByBoard.get(candidate.job_board) ?? 0) + 1,
          );
          if (result.jobs.some((job) => job.country === "Australia"))
            kept.push(candidate);
        } else skipped++;

        if (++done % PROGRESS_EVERY === 0 || done === candidates.length) {
          console.log(
            `Verified ${done}/${candidates.length} (${kept.length} kept)`,
          );
        }
      }
    }),
  );

  return { kept, skipped, verifiedByBoard };
}

// "job_board:company_board_id" of every saved company, so discovery doesn't verify them again.
async function loadSavedBoards(): Promise<Set<string>> {
  const saved = new Set<string>();
  for (let from = 0; ; from += 1_000) {
    const { data, error } = await supabase
      .from("companies")
      .select("job_board, company_board_id")
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not load companies: ${error.message}`);
    for (const row of data)
      saved.add(
        `${row.job_board}:${String(row.company_board_id).toLowerCase()}`,
      );
    if (data.length < 1_000) break;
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

// npm run seed:companies -- [boards...] [--dry-run <file>] [--save <file>]
//   boards       only discover these, e.g. "workday workable"
//   --dry-run    discover and verify, write the boards with an Australian job to <file> and report, without saving
//   --save       save the boards in <file> (from a dry run) without discovering again
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? null : (args[i + 1] ?? null);
  };
  const dryRunFile = option("--dry-run");
  const saveFile = option("--save");
  const boardArgs = args.filter(
    (arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"),
  );
  const boards = boardArgs.length > 0 ? new Set(boardArgs as JobBoard[]) : null;

  let candidates: CompanyCandidate[];
  let kept: CompanyCandidate[];
  let skipped = 0;
  if (saveFile) {
    candidates = kept = JSON.parse(
      readFileSync(saveFile, "utf8"),
    ) as CompanyCandidate[];
  } else {
    const indexIds = await getRecentIndexIds();
    console.log(`Common Crawl indexes ${indexIds.join(", ")}`);
    const saved = await loadSavedBoards();
    const discovered = await discoverCandidates(indexIds, boards);
    candidates = discovered.filter(
      (c) => !saved.has(`${c.job_board}:${c.company_board_id.toLowerCase()}`),
    );
    console.log(
      `${discovered.length - candidates.length} already saved, ${candidates.length} to verify`,
    );
    const verified = await verifyCandidates(candidates);
    kept = verified.kept;
    skipped = verified.skipped;

    if (dryRunFile) {
      writeFileSync(dryRunFile, JSON.stringify(kept, null, 1));
      for (const board of new Set(candidates.map((c) => c.job_board))) {
        const count = (list: CompanyCandidate[]) =>
          list.filter((c) => c.job_board === board).length;
        console.log(
          `${board}: ${count(candidates)} discovered, ${verified.verifiedByBoard.get(board) ?? 0} verified, ${count(kept)} with an Australian job`,
        );
      }
      console.log(
        `Dry run: ${kept.length} boards with an Australian job written to ${dryRunFile}, nothing saved`,
      );
      return;
    }
  }

  const { inserted, failedBatches, failedRows } = await upsertCompanies(kept);
  const existing = kept.length - failedRows - inserted;

  const failed = failedBatches > 0 ? `, ${failedRows} failed to save` : "";
  console.log(
    `Done: ${candidates.length} discovered, ${kept.length} kept, ${skipped} skipped, ${inserted} new, ${existing} existing${failed}`,
  );
  if (failedBatches > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
