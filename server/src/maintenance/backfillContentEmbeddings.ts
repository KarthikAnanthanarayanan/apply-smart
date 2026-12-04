import "../../../database/env.js";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedJobContents, jobContentEmbeddingDeps } from "../ai/embeddings/embeddings.js";
import { embedBatchSize } from "../ai/llm/client/embed.js";
import { isRecord } from "../jobs/boards/shared/http.js";
import { contentKey, contentText, withReadFacts } from "../jobs/ingest/jobContent.js";
import { numberSettings, requireEnv } from "../shared/env.js";

// Gives every job saved before ingest read facts (migration 0070) its facts and content key, then embeds the content of
// every job without a content embedding, once per content key, giving it to all the jobs with that key. Both go in
// batches of BATCH_SIZE jobs with a pause after each, so a live database isn't crowded, and embeddings in batched
// requests retried with backoff when Gemini is busy. Safe to run again or after it stops: what's done is skipped. It
// works on the database DATABASE_URL names, so it can run against a local copy first. With --dry-run nothing is
// embedded or written: it prints how many jobs need facts and what embedding their contents would cost.
//   npm run backfill:content-embeddings -- --dry-run
//   npm run backfill:content-embeddings

const BATCH_SIZE = 500;
const PAUSE_MS = 1_000;
// gemini-embedding-2 text input on the paid tier, US$ per million tokens (ai.google.dev/gemini-api/docs/pricing).
const PRICE_PER_MILLION_TOKENS = 0.2;

export interface StoredJob {
  id: string;
  title: string;
  raw_data: unknown;
  has_facts: boolean;
  embedded: boolean; // has a content embedding
}

export interface FactsUpdate {
  id: string;
  read: { facts: unknown; content_key?: unknown };
}

interface Batch {
  updates: FactsUpdate[];
  contents: Map<string, number>; // key to length in characters
  unembedded: number;
  noContent: number; // of those without a content embedding, jobs with nothing to embed
}

// What a batch of jobs needs: the facts and content key of each job without facts, and the distinct contents of those
// without a content embedding.
export function readBatch(rows: StoredJob[]): Batch {
  const batch: Batch = { updates: [], contents: new Map(), unembedded: 0, noContent: 0 };
  for (const row of rows) {
    if (!isRecord(row.raw_data)) continue;
    if (!row.has_facts) {
      const { facts, content_key } = withReadFacts(row.title, row.raw_data);
      batch.updates.push({ id: row.id, read: content_key === undefined ? { facts } : { facts, content_key } });
    }
    if (row.embedded) continue;
    batch.unembedded++;
    const text = contentText(row.title, row.raw_data);
    if (text) batch.contents.set(contentKey(text), text.length);
    else batch.noContent++;
  }
  return batch;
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

interface FactsResult {
  withoutFacts: number;
  saved: number; // jobs given their facts
  unembedded: number; // jobs without a content embedding, counted on a dry run
  noContent: number;
  contents: Map<string, number>;
}

// Saves the facts of the jobs without, by id. A job ingest saved again meanwhile already has its facts, so it's left as
// it is. A dry run reads the jobs without a content embedding too, to count their contents.
export async function backfillFacts(client: pg.Client, { dryRun, pauseMs = PAUSE_MS }: { dryRun: boolean; pauseMs?: number }) {
  const result: FactsResult = { withoutFacts: 0, saved: 0, unembedded: 0, noContent: 0, contents: new Map() };
  for (let after = "00000000-0000-0000-0000-000000000000"; ; ) {
    const { rows } = await client.query<StoredJob>(
      `select id, title, raw_data, raw_data ? 'facts' as has_facts, content_embedding is not null as embedded
       from jobs
       where id > $1 and (not raw_data ? 'facts' or ($3 and content_embedding is null))
       order by id
       limit $2`,
      [after, BATCH_SIZE, dryRun],
    );
    if (rows.length === 0) break;
    after = rows.at(-1)!.id;
    const batch = readBatch(rows);
    result.withoutFacts += batch.updates.length;
    result.unembedded += batch.unembedded;
    result.noContent += batch.noContent;
    for (const [key, length] of batch.contents) result.contents.set(key, length);
    if (!dryRun && batch.updates.length > 0) {
      const saved = await client.query(
        `update jobs j
         set raw_data = (j.raw_data - 'content_key') || u.read
         from jsonb_to_recordset($1::jsonb) as u(id uuid, read jsonb)
         where j.id = u.id and not j.raw_data ? 'facts'`,
        [JSON.stringify(batch.updates)],
      );
      result.saved += saved.rowCount ?? 0;
    }
    if (rows.length < BATCH_SIZE) break;
    if (pauseMs > 0) await sleep(pauseMs);
  }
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
  const unknown = args.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}. Use --dry-run.`);
  const dryRun = args.includes("--dry-run");
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const started = Date.now();
    const facts = await backfillFacts(client, { dryRun });
    const perMinute = numberSettings.geminiEmbedTextsPerMinute();
    const plan = embeddingPlan([...facts.contents.values()], perMinute, embedBatchSize());
    if (dryRun) {
      const pages = Math.ceil(plan.contents / BATCH_SIZE);
      console.log("Dry run: nothing embedded or written.");
      console.log(`Jobs without facts:               ${facts.withoutFacts}`);
      console.log(`Jobs without a content embedding: ${facts.unembedded}`);
      console.log(`  with nothing to embed:           ${facts.noContent}`);
      console.log(`Distinct contents to embed:       ${plan.contents}`);
      console.log(`Requests:                         ${plan.requests} of up to ${embedBatchSize()} contents`);
      console.log(
        `Time: reading the jobs took ${Math.round((Date.now() - started) / 1000)}s here, pauses included; embedding at ${perMinute} a ` +
          `minute takes about ${plan.minutes} minute(s), plus ${pages * (PAUSE_MS / 1000)}s of pauses`,
      );
      console.log(`Cost: about ${plan.tokens} tokens, US$${plan.dollars.toFixed(4)} at US$${PRICE_PER_MILLION_TOKENS} per million`);
      return;
    }

    console.log(`Gave ${facts.saved}/${facts.withoutFacts} jobs their facts and content key`);
    const embedded = await embedJobContents(null, databaseDeps(client), { page: BATCH_SIZE, pauseMs: PAUSE_MS });
    console.log(`Embedded ${embedded.embedded}/${embedded.missing} job contents, giving ${embedded.jobs} jobs their content's embedding`);
    if (embedded.quotaReached) console.log("Gemini's daily quota ran out: run this again once it resets for the rest.");
    for (const error of embedded.errors) console.error(error);
    const left = await client.query<{ n: number }>("select count(*)::int as n from jobs where content_embedding is null");
    console.log(`Jobs still without a content embedding: ${left.rows[0]!.n} (a job with no ad text never has one)`);
    if (embedded.errors.length > 0) process.exitCode = 1;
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
