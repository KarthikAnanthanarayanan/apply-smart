import {
  fillJobTitleEmbeddings,
  loadEmbeddedTitles,
  loadJobTitles,
  normaliseTitle,
  saveTitleEmbeddings,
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

// The titles cache and Gemini, passed in so tests can run without them.
export const titleEmbeddingDeps = {
  loadEmbeddedTitles,
  saveTitleEmbeddings,
  embed: embedContent as (texts: string[]) => Promise<number[][]>,
};

// The distinct normalised titles, and those of them the titles cache has no embedding for yet.
export async function titlesToEmbed(
  titles: string[],
  deps: Pick<typeof titleEmbeddingDeps, "loadEmbeddedTitles"> = titleEmbeddingDeps,
): Promise<{ distinct: string[]; missing: string[] }> {
  const distinct = [...new Set(titles.map(normaliseTitle).filter(Boolean))];
  const known = await deps.loadEmbeddedTitles(distinct);
  return { distinct, missing: distinct.filter((title) => !known.has(title)) };
}

// Embeds each title the titles cache doesn't have yet, normalised, so a title is embedded once whoever has it: a job's
// or a user's. Saving one gives it to every job with that title.
export async function embedTitles(titles: string[], deps = titleEmbeddingDeps): Promise<EmbedResult> {
  return embedMissing((await titlesToEmbed(titles, deps)).missing, deps);
}

function embedMissing(missing: string[], deps: typeof titleEmbeddingDeps): Promise<EmbedResult> {
  return embedInBatches(
    missing,
    queryText,
    (batch, vectors) => deps.saveTitleEmbeddings(batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) }))),
    "titles",
    deps.embed,
  );
}

// Embeds every job title not in the cache yet, then gives each job without a title embedding its title's.
export async function embedJobTitles(
  deps = titleEmbeddingDeps,
): Promise<EmbedResult & { distinct: number; missing: number; filled: number }> {
  const { distinct, missing } = await titlesToEmbed(await loadJobTitles(), deps);
  const result = await embedMissing(missing, deps);
  const filled = await fillJobTitleEmbeddings();
  return { ...result, distinct: distinct.length, missing: missing.length, filled };
}
