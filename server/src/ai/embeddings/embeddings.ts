import { setTimeout as sleep } from "node:timers/promises";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../database/queries/jobs.js";
import {
  loadCustomTitles,
  loadRoleSummaries,
  loadUnembeddedJobTitles,
  normaliseTitle,
  saveCustomTitles,
  saveJobTitleEmbeddings,
  saveRoleSummaries,
} from "../../../../database/queries/titles.js";
import { baseTitle } from "../../jobs/ingest/baseTitle.js";
import { contentText } from "../../jobs/ingest/jobContent.js";
import { embedBatchSize, embedContent } from "../llm/client/embed.js";
import { GeminiDailyQuotaError } from "../llm/client/errors.js";
import { queryText, similarityText, toVector } from "./texts.js";
import { errorMessage } from "../../shared/errors.js";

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
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = embedBatchSize();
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

// custom_titles and Gemini, passed in so tests can run without them.
export const titleEmbeddingDeps = { loadCustomTitles, saveCustomTitles, embed: embedContent as (texts: string[]) => Promise<number[][]> };

// The distinct normalised titles, and those of them custom_titles doesn't have yet.
export async function titlesToEmbed(
  titles: string[],
  deps: Pick<typeof titleEmbeddingDeps, "loadCustomTitles"> = titleEmbeddingDeps,
): Promise<{ distinct: string[]; missing: string[] }> {
  const distinct = [...new Set(titles.map(normaliseTitle).filter(Boolean))];
  const known = await deps.loadCustomTitles(distinct);
  return { distinct, missing: distinct.filter((title) => !known.has(title)) };
}

// Adds each of the titles users chose that custom_titles doesn't have yet, normalised and embedded, so a title is
// embedded once however many users choose it.
export async function embedTitles(titles: string[], deps = titleEmbeddingDeps): Promise<EmbedResult> {
  return embedInBatches(
    (await titlesToEmbed(titles, deps)).missing,
    similarityText,
    (batch, vectors) => deps.saveCustomTitles(batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) }))),
    "titles",
    deps.embed,
  );
}

// The text a job's normalised title is embedded as: without its stage and seniority words.
export function jobTitleText(title: string): string {
  return similarityText(baseTitle(title));
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobTitleEmbeddingDeps = {
  loadUnembeddedJobTitles,
  saveJobTitleEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the normalised titles of jobs still without an embedding, of these titles or of every job, once each, and
// gives each title's embedding to all its jobs. A job stored with a title another job has took that one's as it was
// saved, so its title isn't embedded again. A title is embedded without its stage and seniority words (baseTitle), so
// a role matches a job of any level the same; its level counts apart.
export async function embedJobTitles(
  titles: string[] | null = null,
  deps = jobTitleEmbeddingDeps,
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const keys = titles === null ? null : [...new Set(titles.map(normaliseTitle).filter(Boolean))];
  if (keys?.length === 0) return { embedded: 0, errors: [], quotaReached: false, missing: 0, jobs: 0 };
  const missing = await deps.loadUnembeddedJobTitles(keys);
  let jobs = 0;
  const result = await embedInBatches(
    missing,
    jobTitleText,
    async (batch, vectors) => {
      jobs += await deps.saveJobTitleEmbeddings(batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) })));
    },
    "job titles",
    deps.embed,
  );
  return { ...result, missing: missing.length, jobs };
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobContentEmbeddingDeps = {
  loadUnembeddedJobContents,
  saveJobContentEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// page: content keys loaded at once (each with its job's board data); pauseMs: the wait after each page.
interface ContentOptions {
  page?: number;
  pauseMs?: number;
}

// Embeds the content of jobs still without a content embedding, of these content keys or of every job, once per key,
// and gives each key's embedding to all its jobs. A job saved with another job's key took that one's as it was saved.
export async function embedJobContents(
  keys: string[] | null = null,
  deps = jobContentEmbeddingDeps,
  { page = 200, pauseMs = 0 }: ContentOptions = {},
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
// compare. Normally a lookup only: a summary is embedded when the first user with it saves their profile.
export async function embedRoleSummaries(summaries: string[], deps = roleSummaryEmbeddingDeps): Promise<EmbedResult> {
  const distinct = [...new Set(summaries)];
  const known = distinct.length > 0 ? await deps.loadRoleSummaries(distinct) : new Set<string>();
  return embedInBatches(
    distinct.filter((summary) => !known.has(summary)),
    similarityText,
    (batch, vectors) => deps.saveRoleSummaries(batch.map((summary, i) => ({ summary, embedding: summaryVector(vectors[i]!) }))),
    "role summaries",
    deps.embed,
  );
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobSummaryEmbeddingDeps = {
  loadUnembeddedJobSummaries,
  saveJobSummaryEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the summaries (signals.ts) of jobs still without a summary embedding, of these summaries or of every job, once
// each, and gives each summary's embedding to all its jobs. A job saved with another job's summary took that one's as
// it was saved. Embedded as the user's role summaries are (embedTitles), so the two compare.
export async function embedJobSummaries(
  summaries: string[] | null = null,
  deps = jobSummaryEmbeddingDeps,
  { page = 500, pauseMs = 0 }: ContentOptions = {},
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
