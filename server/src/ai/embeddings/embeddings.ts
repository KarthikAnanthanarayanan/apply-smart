import {
  forEachUnembedded,
  saveStandardTitleEmbeddings,
} from "../../../../database/queries/standardTitles.js";
import {
  loadEmbeddedTitles,
  saveTitleEmbeddings,
} from "../../../../database/queries/titles.js";
import { embedBatchSize, embedContent } from "../gemini/client/embed.js";
import { GeminiDailyQuotaError } from "../gemini/client/errors.js";
import { queryText, standardTitleText, toVector } from "./texts.js";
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
      result.errors.push(
        `${label} ${start + 1}-${start + batch.length}: ${errorMessage(err)}`,
      );
    }
  }
  return result;
}

// For standard_titles (i.e ESCO) in standard_titles (so customTitles in titles can map to it), runs every night
export async function embedStandardTitles(): Promise<EmbedResult> {
  type StandardTitle = { id: string; name: string; esco_synonyms: string[] };
  const titles: StandardTitle[] = [];
  await forEachUnembedded(
    // gets all the unembedded titles are stores in titles table
    "standard_titles",
    "id, name, esco_synonyms",
    (rows) => {
      titles.push(...(rows as StandardTitle[]));
    },
  );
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

// Embeds customTitle in titles so we can map customTitles to it, runs whenever new title found in job or user added
export async function embedTitles(titles: string[]): Promise<EmbedResult> {
  const known = await loadEmbeddedTitles(titles);
  const missing = [...new Set(titles)].filter((t) => !known.has(t));
  return embedInBatches(
    missing,
    queryText,
    (batch, vectors) =>
      saveTitleEmbeddings(
        batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) })),
      ),
    "titles",
  );
}
