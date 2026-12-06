import { setTimeout as sleep } from "node:timers/promises";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../database/queries/jobs.js";
import { loadRoleSummaries, loadTitleEmbeddings, saveRoleSummaries, saveTitleEmbeddings } from "../../../../database/queries/titles.js";
import { contentText } from "../../jobs/ingest/jobContent.js";
import { embedBatchSize, embedContent } from "../llm/client/embed.js";
import { GeminiDailyQuotaError } from "../llm/client/errors.js";
import { queryText, similarityText, toVector } from "./texts.js";
import { errorMessage } from "../../shared/errors.js";
import { query } from "../../shared/database.js";

interface EmbedResult {
  embedded: number; // vector
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out and the rest will be embedded tmrw (429)
}

// Generics function that can embed anything in batches (just gotto pass in items and function to save, convert ot right format and embed connection)
async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  embed: (texts: string[]) => Promise<number[][]> = embedContent,
  size = embedBatchSize(),
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    try {
      await save(batch, await embed(batch.map(toText)));
      result.embedded += batch.length;
    } catch (err) {
      // avoids error being saved over and over again to errors across batches
      if (err instanceof GeminiDailyQuotaError) {
        result.quotaReached = true;
        break;
      }
      result.errors.push(`${label} ${start + 1}-${start + batch.length}: ${errorMessage(err)}`);
    }
  }
  return result;
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobContentEmbeddingDeps = {
  loadUnembeddedJobContents,
  saveJobContentEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// page: content keys loaded at once (each with its job's board data); pauseMs: the wait after each page; batch: embed
// each page in one request (embedByBatch) rather than in embedContent's.
interface ContentOptions {
  page?: number;
  pauseMs?: number;
  batch?: boolean;
}

// Embeds the content of jobs still without a content embedding, of these content keys or of every job, once per key,
// and gives each key's embedding to all its jobs. A job saved with another job's key took that one's as it was saved.
export async function embedJobContents(
  keys: string[] | null = null,
  deps = jobContentEmbeddingDeps,
  { page = 200, pauseMs = 0, batch = false }: ContentOptions = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = keys === null ? null : [...new Set(keys)];
  if (wanted?.length === 0) return result;
  for (let after: string | null = null; ; ) {
    const rows = await deps.loadUnembeddedJobContents(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.content_key;
    result.missing += rows.length;
    const contents = rows.flatMap((row) => {
      const text = contentText(row.title, row.raw_data);
      return text ? [{ key: row.content_key, text }] : [];
    });
    const done = await embedInBatches(
      contents,
      (content) => content.text,
      async (batch, vectors) => {
        result.jobs += await deps.saveJobContentEmbeddings(
          batch.map((content, i) => ({ key: content.key, embedding: toVector(vectors[i]!) })),
        );
      },
      "job contents",
      deps.embed,
      batch ? page : undefined,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
    if (pauseMs > 0) await sleep(pauseMs);
  }
  return result;
}

// What's kept of a summary's embedding (jobs.summary_embedding, role_summaries): its first dimensions, which rank jobs
// by summary as the whole embedding does (Gemini's embeddings put the most in the first), in a fraction of the space.
export const SUMMARY_DIMENSIONS = 128;
const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));

// role_summaries and Gemini, passed in so tests can run without them.
export const roleSummaryEmbeddingDeps = {
  loadRoleSummaries,
  saveRoleSummaries,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the role summaries (signals.ts) role_summaries doesn't have yet, as job summaries are embedded, so the two
// compare, and says which of them role_summaries has now (stored). A summary is looked up first and embedded only
// when it's new: the first user with it confirming their profile embeds it, once. Saving one another save added
// meanwhile keeps the first (insert, on conflict do nothing).
export async function embedRoleSummaries(
  summaries: string[],
  deps = roleSummaryEmbeddingDeps,
): Promise<EmbedResult & { stored: Set<string> }> {
  return embedNew(
    summaries,
    deps.loadRoleSummaries,
    (summary, embedding) => ({ summary, embedding }),
    deps.saveRoleSummaries,
    "role summaries",
    deps.embed,
  );
}

// title_embeddings, the job titles without one, and Gemini, passed in so tests can run without them.
export const titleEmbeddingDeps = {
  loadTitleEmbeddings,
  saveTitleEmbeddings,
  loadUnembeddedJobTitles: async () =>
    (
      await query<{ title: string }>(
        `select distinct j.clean_title as title from jobs j
         where j.clean_title is not null and not exists (select 1 from title_embeddings t where t.title = j.clean_title)`,
        [],
      )
    ).rows.map((row) => row.title),
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the titles titleMatch compares (signals.ts: roleTitleText, jobTitleText) that title_embeddings doesn't have
// yet, each once for every user and job with it, as summaries are, and says which of them it has now (stored). Null:
// every job title without one, each request a batch of size (embedByBatch's, nightly).
export async function embedTitles(
  titles: string[] | null,
  deps = titleEmbeddingDeps,
  size?: number,
): Promise<EmbedResult & { stored: Set<string> }> {
  return embedNew(
    titles ?? (await deps.loadUnembeddedJobTitles()),
    deps.loadTitleEmbeddings,
    (title, embedding) => ({ title, embedding }),
    deps.saveTitleEmbeddings,
    "titles",
    deps.embed,
    size,
  );
}

// Embeds the texts a table keyed by text doesn't have yet, once each, keeping their first SUMMARY_DIMENSIONS.
async function embedNew<Row>(
  texts: string[],
  load: (texts: string[]) => Promise<Set<string>>,
  row: (text: string, embedding: string) => Row,
  save: (rows: Row[]) => Promise<void>,
  label: string,
  embed: (texts: string[]) => Promise<number[][]>,
  size?: number,
): Promise<EmbedResult & { stored: Set<string> }> {
  const distinct = [...new Set(texts)];
  const stored = distinct.length > 0 ? await load(distinct) : new Set<string>();
  const result = await embedInBatches(
    distinct.filter((text) => !stored.has(text)),
    similarityText,
    async (batch, vectors) => {
      await save(batch.map((text, i) => row(text, summaryVector(vectors[i]!))));
      for (const text of batch) stored.add(text);
    },
    label,
    embed,
    size,
  );
  return { ...result, stored };
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobSummaryEmbeddingDeps = {
  loadUnembeddedJobSummaries,
  saveJobSummaryEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the summaries (signals.ts) of jobs still without a summary embedding, of these summaries or of every job, once
// each, and gives each summary's embedding to all its jobs. A job saved with another job's summary took that one's as
// it was saved. Embedded as the user's role summaries are (embedRoleSummaries), so the two compare.
export async function embedJobSummaries(
  summaries: string[] | null = null,
  deps = jobSummaryEmbeddingDeps,
  { page = 500, pauseMs = 0, batch = false }: ContentOptions = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = summaries === null ? null : [...new Set(summaries)];
  if (wanted?.length === 0) return result;
  for (let after: string | null = null; ; ) {
    const rows = await deps.loadUnembeddedJobSummaries(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!;
    result.missing += rows.length;
    const done = await embedInBatches(
      rows,
      similarityText,
      async (batch, vectors) => {
        result.jobs += await deps.saveJobSummaryEmbeddings(batch.map((summary, i) => ({ summary, embedding: summaryVector(vectors[i]!) })));
      },
      "job summaries",
      deps.embed,
      batch ? page : undefined,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
    if (pauseMs > 0) await sleep(pauseMs);
  }
  return result;
}

// The embedding of a profile's text, as a vector for profiles.profile_embedding. It's the query job contents are
// compared with.
export async function embedProfile(text: string, embed: (texts: string[]) => Promise<number[][]> = embedContent): Promise<string> {
  const [vector] = await embed([queryText(text)]);
  return toVector(vector!);
}
