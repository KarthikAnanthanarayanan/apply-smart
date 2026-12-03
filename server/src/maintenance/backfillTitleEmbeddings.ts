import path from "node:path";
import dotenv from "dotenv";
import pg from "pg";
import { embedJobTitles, embedTitles, jobTitleEmbeddingDeps, titleEmbeddingDeps, titlesToEmbed } from "../ai/embeddings/embeddings.js";
import { queryText } from "../ai/embeddings/texts.js";
import { embedBatchSize } from "../ai/llm/client/embed.js";
import { numberSettings, requireEnv } from "../shared/env.js";

// Embeds every job title no job has an embedding for yet, once each, giving it to all the jobs with that title; adds
// every title users want that custom_titles doesn't have; then gives each match scored before matched_title existed
// its user's nearest title. Embeddings go in batched requests, retried with backoff when Gemini is busy. Safe to run
// again or after it stops: what's done is skipped. It works on the database DATABASE_URL names, so it can run against
// a local copy first. With --dry-run nothing is embedded or written.
//   npm run backfill:title-embeddings -- --dry-run
//   npm run backfill:title-embeddings

dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env"), quiet: true });

// gemini-embedding-2 text input on the paid tier, US$ per million tokens (ai.google.dev/gemini-api/docs/pricing).
const PRICE_PER_MILLION_TOKENS = 0.2;
const SAMPLE = 15; // titles to embed printed by a dry run

// What embedding these titles costs: the batched requests, the minutes at the per-minute limit, and the price at
// roughly four characters a token.
export function backfillPlan(titles: string[], perMinute: number, perRequest: number) {
  const tokens = titles.reduce((sum, title) => sum + Math.ceil(queryText(title).length / 4), 0);
  return {
    titles: titles.length,
    batches: Math.ceil(titles.length / perRequest),
    minutes: Math.ceil(titles.length / perMinute),
    tokens,
    dollars: (tokens / 1_000_000) * PRICE_PER_MILLION_TOKENS,
  };
}

// Jobs and custom_titles through a direct connection.
export function databaseDeps(client: pg.Client) {
  const jobs: typeof jobTitleEmbeddingDeps = {
    ...jobTitleEmbeddingDeps,
    loadUnembeddedJobTitles: async (titles) =>
      (await client.query<{ title: string }>("select title from unembedded_job_titles($1)", [titles])).rows.map((row) => row.title),
    saveJobTitleEmbeddings: async (rows) =>
      (
        await client.query<{ n: number }>("select save_job_title_embeddings($1, $2) as n", [
          rows.map((row) => row.title),
          rows.map((row) => row.embedding),
        ])
      ).rows[0]!.n,
  };
  const custom: typeof titleEmbeddingDeps = {
    ...titleEmbeddingDeps,
    loadCustomTitles: async (titles) =>
      new Set(
        (await client.query<{ title: string }>("select title from custom_titles where title = any($1)", [titles])).rows.map((r) => r.title),
      ),
    saveCustomTitles: async (rows) => {
      await client.query(
        `insert into custom_titles (title, embedding)
         select title, embedding::vector from unnest($1::text[], $2::text[]) as t(title, embedding)
         on conflict (title) do nothing`,
        [rows.map((row) => row.title), rows.map((row) => row.embedding)],
      );
    },
  };
  return { jobs, custom };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}. Use --dry-run.`);
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const deps = databaseDeps(client);
    const wanted = (await client.query<{ name: string }>("select unnest(wanted_roles) as name from profiles")).rows.map((row) => row.name);
    if (args.includes("--dry-run")) {
      const counts = (
        await client.query<{ jobs: number; distinct: number; embedded: number }>(
          `select count(*)::int as jobs, count(distinct normalise_title(title))::int as distinct,
                  count(distinct normalise_title(title)) filter (where title_embedding is not null)::int as embedded
           from jobs`,
        )
      ).rows[0]!;
      const jobTitles = await deps.jobs.loadUnembeddedJobTitles(null);
      const userTitles = await titlesToEmbed(wanted, deps.custom);
      const perMinute = numberSettings.geminiEmbedTextsPerMinute();
      const plan = backfillPlan([...jobTitles, ...userTitles.missing], perMinute, embedBatchSize());
      console.log(`Dry run: nothing embedded or written. ${counts.jobs} jobs.`);
      console.log(`Distinct normalised job titles:   ${counts.distinct}`);
      console.log(`  with an embedding on their jobs: ${counts.embedded}`);
      console.log(`  to embed:                        ${jobTitles.length}`);
      console.log(`Distinct titles users want:       ${userTitles.distinct.length}`);
      console.log(`  in custom_titles:                ${userTitles.distinct.length - userTitles.missing.length}`);
      console.log(`  to embed:                        ${userTitles.missing.length}`);
      console.log(`Batches:                          ${plan.batches} of up to ${embedBatchSize()} titles`);
      console.log(`Time at ${perMinute} titles a minute: about ${plan.minutes} minute(s)`);
      console.log(`Cost: about ${plan.tokens} tokens, US$${plan.dollars.toFixed(4)} at US$${PRICE_PER_MILLION_TOKENS} per million`);
      const sample = [...jobTitles, ...userTitles.missing].slice(0, SAMPLE);
      if (sample.length > 0) console.log(`First ${sample.length}: ${sample.join(" | ")}`);
      return;
    }

    const jobs = await embedJobTitles(null, deps.jobs);
    console.log(`Embedded ${jobs.embedded}/${jobs.missing} job titles, giving ${jobs.jobs} jobs their title's embedding`);
    const users = await embedTitles(wanted, deps.custom);
    console.log(`Added ${users.embedded} titles users want to custom_titles`);
    const errors = [...jobs.errors, ...users.errors];
    if (jobs.quotaReached || users.quotaReached) console.log("Gemini's daily quota ran out: run this again once it resets for the rest.");
    for (const error of errors) console.error(error);
    const matched = await client.query<{ n: number }>("select fill_matched_titles() as n");
    console.log(`Gave ${matched.rows[0]!.n} matches the title nearest their job's`);
    const left = await client.query<{ n: number }>("select count(*)::int as n from jobs where title_embedding is null");
    console.log(`Jobs still without a title embedding: ${left.rows[0]!.n}`);
    if (errors.length > 0) process.exitCode = 1;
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
