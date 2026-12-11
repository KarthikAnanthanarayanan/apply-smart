import { supabase } from "../../../../database/client.js";
import { inList, inListBatches } from "../../../../database/queries/inList.js";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../database/queries/jobs.js";
import { embedBatchSize, embedByBatch, embedContent } from "../llm/client/embed.js";
import { GeminiDailyQuotaError } from "../llm/client/errors.js";
import { documentText, similarityText, toVector } from "./texts.js";
import { errorMessage } from "../../shared/errors.js";
import { query } from "../../shared/database.js";

interface EmbedResult {
  embedded: number;
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out and the rest will be embedded tmrw (429)
}

// batchSize: items embedded in one request through Gemini's Batch API (embedByBatch, nightly); null: as many as one
// embedContent request takes.
async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  batchSize: number | null,
  onDemand: boolean,
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = batchSize ?? embedBatchSize(onDemand);
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    try {
      const texts = batch.map(toText);
      await save(batch, await (batchSize === null ? embedContent(texts, onDemand) : embedByBatch(texts)));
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

// Embeds the content of jobs still without a content embedding, of these content keys or of every job, once per key,
// and gives each key's embedding to all its jobs. A job saved with another job's key took that one's as it was saved.
// page: content keys loaded at once (each with its job's board data); batch: embed each page in one request
// (embedByBatch) rather than in embedContent's.
export async function embedJobContents(
  keys: string[] | null = null,
  { page = 200, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = keys === null ? null : [...new Set(keys)];
  if (wanted?.length === 0) return result;
  for (let after: string | null = null; ; ) {
    const rows = await loadUnembeddedJobContents(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.content_key;
    result.missing += rows.length;
    const contents = rows.flatMap((row) => {
      const ad = (row.raw_data as { ad?: unknown } | null)?.ad;
      return ad && typeof ad === "string" ? [{ key: row.content_key, text: documentText(row.title, ad) }] : [];
    });
    const done = await embedInBatches(
      contents,
      (content) => content.text,
      async (batch, vectors) => {
        result.jobs += await saveJobContentEmbeddings(batch.map((content, i) => ({ key: content.key, embedding: toVector(vectors[i]!) })));
      },
      "job contents",
      batch ? page : null,
      false,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
  }
  return result;
}

// What's kept of a summary's embedding (jobs.summary_embedding, role_summaries): its first dimensions, which rank jobs
// by summary as the whole embedding does (Gemini's embeddings put the most in the first), in a fraction of the space.
export const SUMMARY_DIMENSIONS = 128;
const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));

// Embeds the titles titleMatch compares (signals.ts: cleanTitle, jobTitleText) that title_embeddings doesn't have
// yet, each once for every user and job with it, as summaries are, and says which of them it has now (stored). Null:
// every job title without one. batchSize: as embedInBatches takes it.
export async function embedTitles(
  titles: string[] | null,
  batchSize: number | null = null,
  onDemand = false,
): Promise<EmbedResult & { stored: Set<string> }> {
  const all =
    titles ??
    (
      await query<{ title: string }>(
        `select distinct j.raw_data->>'clean_title' as title from jobs j
         where j.raw_data ? 'clean_title' and not exists (select 1 from title_embeddings t where t.title = j.raw_data->>'clean_title')`,
        [],
      )
    ).rows.map((row) => row.title);
  return embedNew(all, "title_embeddings", "title", "titles", batchSize, onDemand);
}

// Embeds the texts a table keyed by text (role_summaries by summary, title_embeddings by title) doesn't have yet, once
// each, keeping their first SUMMARY_DIMENSIONS, and says which of them the table has now (stored). A text another save
// added first keeps its own embedding (insert, on conflict do nothing).
export async function embedNew(
  texts: string[],
  table: string,
  key: string,
  label: string,
  batchSize: number | null,
  onDemand: boolean,
): Promise<EmbedResult & { stored: Set<string> }> {
  const distinct = [...new Set(texts)];
  const stored = new Set<string>();
  for (const batch of inListBatches(distinct)) {
    const { data, error } = await supabase.from(table).select(key).filter(key, "in", inList(batch));
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    for (const row of data as unknown as Record<string, string>[]) stored.add(row[key]!);
  }
  const result = await embedInBatches(
    distinct.filter((text) => !stored.has(text)),
    similarityText,
    async (batch, vectors) => {
      const rows = batch.map((text, i) => ({ [key]: text, embedding: summaryVector(vectors[i]!) }));
      const { error } = await supabase.from(table).upsert(rows, { onConflict: key, ignoreDuplicates: true });
      if (error) throw new Error(`Could not save ${table}: ${error.message}`);
      for (const text of batch) stored.add(text);
    },
    label,
    batchSize,
    onDemand,
  );
  return { ...result, stored };
}

// Embeds the summaries (signals.ts) of jobs still without a summary embedding, of these summaries or of every job, once
// each, and gives each summary's embedding to all its jobs. A job saved with another job's summary took that one's as
// it was saved. Embedded as the user's role summaries are (embedNew), so the two compare.
export async function embedJobSummaries(
  summaries: string[] | null = null,
  { page = 500, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = summaries === null ? null : [...new Set(summaries)];
  if (wanted?.length === 0) return result;
  for (let after: string | null = null; ; ) {
    const rows = await loadUnembeddedJobSummaries(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!;
    result.missing += rows.length;
    const done = await embedInBatches(
      rows,
      similarityText,
      async (batch, vectors) => {
        result.jobs += await saveJobSummaryEmbeddings(batch.map((summary, i) => ({ summary, embedding: summaryVector(vectors[i]!) })));
      },
      "job summaries",
      batch ? page : null,
      false,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
  }
  return result;
}
