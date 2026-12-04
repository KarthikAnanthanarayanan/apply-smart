import "../../../database/env.js";
import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { embedJobSummaries, jobSummaryEmbeddingDeps } from "../ai/embeddings/embeddings.js";
import { isRecord } from "../jobs/boards/shared/http.js";
import { readJobFacts } from "../jobs/ingest/jobFacts.js";
import { jobSummaryText, titleField, titleWords } from "../matching/signals.js";
import { requireEnv } from "../shared/env.js";

// Gives every job saved before the match model read title signals (signals.ts) its raw_data.title_words, title_field
// and summary, as ingest now reads them off its title and stored facts, then embeds every summary still without an
// embedding, once each, giving it to all the jobs with that summary. Summaries embedded elsewhere can be loaded first
// with --from, so a database copies another's instead of embedding them again; --export writes this database's for
// that. In batches with a pause after each, so a live database isn't crowded. Safe to run again or after it stops:
// what's done is skipped. It works on the database DATABASE_URL names. With --dry-run nothing is written or embedded.
//   npm run backfill:title-signals -- --dry-run
//   npm run backfill:title-signals -- --from summaries.jsonl
//   npm run backfill:title-signals -- --export summaries.jsonl

const BATCH_SIZE = 500;
const PAUSE_MS = 500;
// gemini-embedding-2 text input on the paid tier, US$ per million tokens (ai.google.dev/gemini-api/docs/pricing).
const PRICE_PER_MILLION_TOKENS = 0.2;

interface StoredJob {
  id: string;
  title: string;
  raw_data: unknown;
  hash: string; // md5 of raw_data as it was read, so a job ingest saved again meanwhile is left as it is
}

// What ingest stores for the job's title signals, or null when it already has them.
export function signalsUpdate(job: Pick<StoredJob, "title" | "raw_data">): Record<string, unknown> | null {
  const raw = job.raw_data;
  if (!isRecord(raw)) return null;
  const normalised = normaliseTitle(job.title);
  const signals: Record<string, unknown> = {
    title_words: titleWords(normalised),
    title_field: titleField(normalised),
    summary: jobSummaryText(normalised, readJobFacts(raw.facts)),
  };
  const same = Object.entries(signals).every(([key, value]) => JSON.stringify(raw[key]) === JSON.stringify(value));
  return same ? null : signals;
}

async function backfillSignals(client: pg.Client, dryRun: boolean): Promise<{ jobs: number; changed: number; saved: number }> {
  const result = { jobs: 0, changed: 0, saved: 0 };
  for (let after = ""; ; ) {
    const { rows } = await client.query<StoredJob>(
      "select id, title, raw_data, md5(raw_data::text) as hash from jobs where id::text > $1 order by id::text limit $2",
      [after, BATCH_SIZE],
    );
    if (rows.length === 0) break;
    after = rows.at(-1)!.id;
    result.jobs += rows.length;
    const updates = rows.flatMap((row) => {
      const signals = signalsUpdate(row);
      return signals ? [{ id: row.id, hash: row.hash, signals }] : [];
    });
    result.changed += updates.length;
    if (!dryRun && updates.length > 0) {
      const saved = await client.query(
        `update jobs j set raw_data = j.raw_data || u.signals
         from jsonb_to_recordset($1::jsonb) as u(id uuid, hash text, signals jsonb)
         where j.id = u.id and md5(j.raw_data::text) = u.hash`,
        [JSON.stringify(updates)],
      );
      result.saved += saved.rowCount ?? 0;
      await sleep(PAUSE_MS);
    }
    if (rows.length < BATCH_SIZE) break;
  }
  return result;
}

// Loads summary embeddings from a file of JSON lines, {"summary": ..., "embedding": "[...]"}, into the jobs with those
// summaries still without one. How many jobs got one.
async function loadSummaries(client: pg.Client, file: string): Promise<{ read: number; jobs: number }> {
  const result = { read: 0, jobs: 0 };
  let batch: { summary: string; embedding: string }[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const { rows } = await client.query<{ n: number }>("select save_job_summary_embeddings($1, $2) as n", [
      batch.map((row) => row.summary),
      batch.map((row) => row.embedding),
    ]);
    result.jobs += rows[0]!.n;
    batch = [];
  };
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (!line.trim()) continue;
    batch.push(JSON.parse(line) as { summary: string; embedding: string });
    result.read++;
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return result;
}

// Writes every distinct summary with its embedding as JSON lines, for --from on another database.
async function exportSummaries(client: pg.Client, file: string): Promise<number> {
  const out = createWriteStream(file);
  let count = 0;
  for (let after = ""; ; ) {
    const { rows } = await client.query<{ summary: string; embedding: string }>(
      `select distinct on (raw_data->>'summary') raw_data->>'summary' as summary, summary_embedding::text as embedding
       from jobs where summary_embedding is not null and raw_data->>'summary' > $1
       order by raw_data->>'summary' limit $2`,
      [after, BATCH_SIZE],
    );
    if (rows.length === 0) break;
    after = rows.at(-1)!.summary;
    for (const row of rows) out.write(`${JSON.stringify(row)}\n`);
    count += rows.length;
  }
  await new Promise((resolve) => out.end(resolve));
  return count;
}

// Job summaries through a direct connection.
function databaseDeps(client: pg.Client): typeof jobSummaryEmbeddingDeps {
  return {
    ...jobSummaryEmbeddingDeps,
    loadUnembeddedJobSummaries: async (summaries, after, limit) =>
      (
        await client.query<{ summary: string }>("select summary from unembedded_job_summaries($1, $2, $3)", [summaries, after, limit])
      ).rows.map((row) => row.summary),
    saveJobSummaryEmbeddings: async (rows) =>
      (
        await client.query<{ n: number }>("select save_job_summary_embeddings($1, $2) as n", [
          rows.map((row) => row.summary),
          rows.map((row) => row.embedding),
        ])
      ).rows[0]!.n,
  };
}

function parseArgs(argv: string[]): { dryRun: boolean; from: string | null; exportTo: string | null } {
  let dryRun = false;
  let from: string | null = null;
  let exportTo: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--from") from = argv[++i] ?? null;
    else if (arg === "--export") exportTo = argv[++i] ?? null;
    else throw new Error(`Unknown option ${arg}. Use --dry-run, --from <file> or --export <file>.`);
  }
  return { dryRun, from, exportTo };
}

async function main(): Promise<void> {
  const { dryRun, from, exportTo } = parseArgs(process.argv.slice(2));
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (exportTo) {
      console.log(`Wrote ${await exportSummaries(client, exportTo)} summaries with their embeddings to ${exportTo}`);
      return;
    }
    const signals = await backfillSignals(client, dryRun);
    if (dryRun) {
      const { rows } = await client.query<{ n: number; chars: number }>(
        "select count(distinct raw_data->>'summary')::int as n, coalesce(sum(distinct length(raw_data->>'summary')), 0)::int as chars from jobs where summary_embedding is null and raw_data ? 'summary'",
      );
      console.log("Dry run: nothing written or embedded.");
      console.log(`Jobs: ${signals.jobs}, whose title signals would change: ${signals.changed}`);
      console.log(
        `Summaries without an embedding now: ${rows[0]!.n} (about US$${((rows[0]!.chars / 4 / 1e6) * PRICE_PER_MILLION_TOKENS).toFixed(4)} to embed)`,
      );
      return;
    }
    console.log(`Gave ${signals.saved}/${signals.changed} of ${signals.jobs} jobs their title signals`);
    if (from) {
      const loaded = await loadSummaries(client, from);
      console.log(`Loaded ${loaded.read} summary embeddings from ${from}, giving ${loaded.jobs} jobs one`);
    }
    const embedded = await embedJobSummaries(null, databaseDeps(client), { page: BATCH_SIZE, pauseMs: PAUSE_MS });
    console.log(`Embedded ${embedded.embedded}/${embedded.missing} job summaries, giving ${embedded.jobs} jobs their summary's embedding`);
    if (embedded.quotaReached) console.log("Gemini's daily quota ran out: run this again once it resets for the rest.");
    for (const error of embedded.errors) console.error(error);
    const left = await client.query<{ n: number }>("select count(*)::int as n from jobs where summary_embedding is null");
    console.log(`Jobs still without a summary embedding: ${left.rows[0]!.n}`);
    if (embedded.errors.length > 0 || left.rows[0]!.n > 0) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
