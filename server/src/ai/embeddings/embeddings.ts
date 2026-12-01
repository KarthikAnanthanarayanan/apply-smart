import {
  forEachUnembedded,
  saveStandardTitleEmbeddings,
} from "../../../../database/queries/standardTitles.js";
import {
  loadEmbeddedTitles,
  saveTitleEmbeddings,
} from "../../../../database/queries/titles.js";
import {
  embedContent,
  isDailyQuotaError,
  embedBatchSize,
} from "../gemini/client.js";
import {
  standardTitleText,
  titleText,
  toVector,
} from "./texts.js";
import { errorMessage } from "../../shared/errors.js";

interface EmbedResult {
  embedded: number; // vector
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out and the rest will be embedded tmrw
}

// Embeds items MAX_EMBED_TEXTS at a time and saves each batch. A failed batch is reported and the rest carry on.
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
      // Not an error: the client has logged it, and the rest are embedded on a later run.
      if (isDailyQuotaError(err)) {
        result.quotaReached = true;
        break;
      }
      result.errors.push(
        `${label} ${start + 1}-${start + batch.length}: ${errorMessage(err)}`,
      );
    }
  }
  return result;
}

// Every standard title without an embedding, with its ESCO synonyms as context.
export async function embedStandardTitles(): Promise<EmbedResult> {
  type StandardTitle = { id: string; name: string; esco_synonyms: string[] };
  const titles: StandardTitle[] = [];
  await forEachUnembedded("standard_titles", "id, name, esco_synonyms", (rows) => {
    titles.push(...(rows as StandardTitle[]));
  });
  return embedInBatches(
    titles,
    (t) => standardTitleText(t.name, t.esco_synonyms),
    (batch, vectors) =>
      saveStandardTitleEmbeddings(
        batch.map((t) => t.id),
        vectors.map(toVector),
      ),
    "standard titles",
  );
}

// Embeds the free-text titles to be tagged (job titles and user roles) that don't have an embedding yet, once each.
export async function embedTitles(titles: string[]): Promise<EmbedResult> {
  const known = await loadEmbeddedTitles(titles);
  const missing = [...new Set(titles)].filter((t) => !known.has(t));
  return embedInBatches(
    missing,
    titleText,
    (batch, vectors) =>
      saveTitleEmbeddings(
        batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) })),
      ),
    "titles",
  );
}
