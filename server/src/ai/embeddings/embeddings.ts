import {
  loadCustomTitles,
  loadUnembeddedJobTitles,
  normaliseTitle,
  saveCustomTitles,
  saveJobTitleEmbeddings,
} from "../../../../database/queries/titles.js";
import { embedBatchSize, embedContent } from "../llm/client/embed.js";
import { GeminiDailyQuotaError } from "../llm/client/errors.js";
import { queryText, toVector } from "./texts.js";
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
export const titleEmbeddingDeps = {
  loadCustomTitles,
  saveCustomTitles,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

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
    queryText,
    (batch, vectors) => deps.saveCustomTitles(batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) }))),
    "titles",
    deps.embed,
  );
}

// Jobs and Gemini, passed in so tests can run without them.
export const jobTitleEmbeddingDeps = {
  loadUnembeddedJobTitles,
  saveJobTitleEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// Embeds the normalised titles of jobs still without an embedding, of these titles or of every job, once each, and
// gives each title's embedding to all its jobs. A job stored with a title another job has took that one's as it was
// saved, so its title isn't embedded again.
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
    queryText,
    async (batch, vectors) => {
      jobs += await deps.saveJobTitleEmbeddings(batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) })));
    },
    "job titles",
    deps.embed,
  );
  return { ...result, missing: missing.length, jobs };
}
