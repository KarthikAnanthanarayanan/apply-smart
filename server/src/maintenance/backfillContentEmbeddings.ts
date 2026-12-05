import "../../../database/env.js";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedJobContents, jobContentEmbeddingDeps } from "../ai/embeddings/embeddings.js";
import { embedBatchSize } from "../ai/llm/client/embed.js";
import { isRecord } from "../jobs/boards/shared/http.js";
import { employerKey, repeatedByEmployer } from "../jobs/ingest/ingestJobs.js";
import { contentText, storedRaw, withReadFacts } from "../jobs/ingest/jobContent.js";
import { numberSettings, requireEnv } from "../shared/env.js";

// Cleans the ad of every job saved before ads were cleaned (raw_data without "ad"), or with --all of every job, as
// ingest cleans a new one: a company at a time, so the paragraphs an employer repeats across its ads are left out. A
// job whose cleaned ad changes gets its new facts and content key, and loses its content embedding unless another job
// has that key. Then embeds the content of every job without a content embedding, once per content key, giving it to
// all the jobs with that key. Both go in batches with a pause after each, so a live database isn't crowded, and
// embeddings in batched requests retried with backoff when Gemini is busy. Safe to run again or after it stops: what's
// done is skipped. It works on the database DATABASE_URL names, so it can run against a local copy first. With
// --dry-run nothing is embedded or written: it prints how many jobs it would clean and what embedding would cost.
//   npm run backfill:content-embeddings -- --dry-run
//   npm run backfill:content-embeddings -- --all

const BATCH_SIZE = 500;
const PAUSE_MS = 1_000;
// gemini-embedding-2 text input on the paid tier, US$ per million tokens (ai.google.dev/gemini-api/docs/pricing).
const PRICE_PER_MILLION_TOKENS = 0.2;

export interface StoredJob {
  id: string;
  title: string;
  company_name: string | null;
  raw_data: unknown;
  hash: string; // md5 of raw_data as it was read, so a job ingest saved again meanwhile is left as it is
  embedded: boolean; // has a content embedding
}

export interface CleanedJob {
  id: string;
  hash: string;
  raw: Record<string, unknown>;
}

interface Cleaned {
  updates: CleanedJob[]; // jobs whose stored data changes
  contents: Map<string, number>; // content key to length in characters, of the jobs left without a content embedding
  noAd: number; // jobs cleaned to no ad
}

// One company's jobs cleaned: those without a cleaned ad, or all of them. A job's data changes only when what's read
// from it does.
export function cleanCompany(rows: StoredJob[], companyName: string, all: boolean): Cleaned {
  const jobs = rows.filter((row): row is StoredJob & { raw_data: Record<string, unknown> } => isRecord(row.raw_data));
  const repeated = repeatedByEmployer(
    jobs.map((row) => ({ company_name: row.company_name, raw_data: row.raw_data })),
    companyName,
  );
  const cleaned: Cleaned = { updates: [], contents: new Map(), noAd: 0 };
  for (const row of jobs) {
    if (!all && "ad" in row.raw_data) continue;
    const raw = storedRaw(withReadFacts(row.title, row.raw_data, { repeated: repeated.get(employerKey(row, companyName)) }));
    const text = contentText(row.title, raw);
    if (!text) cleaned.noAd++;
    const changed = JSON.stringify(sortedKeys(raw)) !== JSON.stringify(sortedKeys(row.raw_data));
    if (changed) cleaned.updates.push({ id: row.id, hash: row.hash, raw });
    const keyKept = !changed || raw.content_key === row.raw_data.content_key;
    if (text && !(row.embedded && keyKept)) cleaned.contents.set(raw.content_key as string, text.length);
  }
  return cleaned;
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedKeys(value[key])]),
  );
}

// What embedding these contents costs: the batched requests, the minutes at the per-minute limit, and the price at
// roughly four characters a token.
export function embeddingPlan(lengths: number[], perMinute: number, perRequest: number) {
  const tokens = lengths.reduce((sum, length) => sum + Math.ceil(length / 4), 0);
  return {
    contents: lengths.length,
    requests: Math.ceil(lengths.length / perRequest),
    minutes: Math.ceil(lengths.length / perMinute),
    tokens,
    dollars: (tokens / 1_000_000) * PRICE_PER_MILLION_TOKENS,
  };
}

interface CleanResult {
  companies: number;
  changed: number; // jobs whose cleaned ad, facts or content key changed
  saved: number;
  noAd: number;
  contents: Map<string, number>;
}

// Cleans the jobs of each company with any to clean, saving those that changed in batches.
export async function backfillAds(
  client: pg.Client,
  { dryRun, all, pauseMs = PAUSE_MS }: { dryRun: boolean; all: boolean; pauseMs?: number },
): Promise<CleanResult> {
  const result: CleanResult = { companies: 0, changed: 0, saved: 0, noAd: 0, contents: new Map() };
  const { rows: companies } = await client.query<{ id: string; name: string }>(
    `select c.id, c.name from companies c
     where exists (select 1 from jobs j where j.company_id = c.id and ($1 or not j.raw_data ? 'ad'))
     order by c.id`,
    [all],
  );
  let pending: CleanedJob[] = [];
  const flush = async () => {
    if (!dryRun && pending.length > 0) {
      const saved = await client.query(
        `update jobs j
         set raw_data = u.raw
         from jsonb_to_recordset($1::jsonb) as u(id uuid, hash text, raw jsonb)
         where j.id = u.id and md5(j.raw_data::text) = u.hash`,
        [JSON.stringify(pending)],
      );
      result.saved += saved.rowCount ?? 0;
      if (pauseMs > 0) await sleep(pauseMs);
    }
    pending = [];
  };
  for (const company of companies) {
    const { rows } = await client.query<StoredJob>(
      `select id, title, company_name, raw_data, md5(raw_data::text) as hash, content_embedding is not null as embedded
       from jobs where company_id = $1 order by id`,
      [company.id],
    );
    const cleaned = cleanCompany(rows, company.name, all);
    result.companies++;
    result.changed += cleaned.updates.length;
    result.noAd += cleaned.noAd;
    for (const [key, length] of cleaned.contents) result.contents.set(key, length);
    pending.push(...cleaned.updates);
    if (pending.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return result;
}

// Job contents through a direct connection.
export function databaseDeps(client: pg.Client): typeof jobContentEmbeddingDeps {
  return {
    ...jobContentEmbeddingDeps,
    loadUnembeddedJobContents: async (keys, after, limit) =>
      (
        await client.query<{ content_key: string; title: string; raw_data: unknown }>(
          "select content_key, title, raw_data from unembedded_job_contents($1, $2, $3)",
          [keys, after, limit],
        )
      ).rows,
    saveJobContentEmbeddings: async (rows) =>
      (
        await client.query<{ n: number }>("select save_job_content_embeddings($1, $2) as n", [
          rows.map((row) => row.key),
          rows.map((row) => row.embedding),
        ])
      ).rows[0]!.n,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--dry-run" && arg !== "--all");
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}. Use --dry-run or --all.`);
  const dryRun = args.includes("--dry-run");
  const all = args.includes("--all");
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const started = Date.now();
    const cleaned = await backfillAds(client, { dryRun, all });
    const perMinute = numberSettings.geminiEmbedTextsPerMinute();
    const plan = embeddingPlan([...cleaned.contents.values()], perMinute, embedBatchSize());
    if (dryRun) {
      console.log("Dry run: nothing embedded or written.");
      console.log(`Companies with jobs to clean:     ${cleaned.companies}`);
      console.log(`Jobs whose cleaned ad changes:    ${cleaned.changed}`);
      console.log(`  cleaned to no ad:                ${cleaned.noAd}`);
      console.log(`Distinct contents to embed:       ${plan.contents}`);
      console.log(`Requests:                         ${plan.requests} of up to ${embedBatchSize()} contents`);
      console.log(
        `Time: reading the jobs took ${Math.round((Date.now() - started) / 1000)}s here; embedding at ${perMinute} a ` +
          `minute takes about ${plan.minutes} minute(s)`,
      );
      console.log(`Cost: about ${plan.tokens} tokens, US$${plan.dollars.toFixed(4)} at US$${PRICE_PER_MILLION_TOKENS} per million`);
      return;
    }

    console.log(`Cleaned the ads of ${cleaned.companies} companies' jobs: saved ${cleaned.saved}/${cleaned.changed} that changed`);
    const embedded = await embedJobContents(null, databaseDeps(client), { page: BATCH_SIZE, pauseMs: PAUSE_MS });
    console.log(`Embedded ${embedded.embedded}/${embedded.missing} job contents, giving ${embedded.jobs} jobs their content's embedding`);
    if (embedded.quotaReached) console.log("Gemini's daily quota ran out: run this again once it resets for the rest.");
    for (const error of embedded.errors) console.error(error);
    const left = await client.query<{ n: number }>(
      "select count(*)::int as n from jobs where content_embedding is null and raw_data->>'ad' is not null",
    );
    console.log(`Jobs with an ad still without a content embedding: ${left.rows[0]!.n}`);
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
