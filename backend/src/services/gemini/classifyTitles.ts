import { setTimeout as sleep } from "node:timers/promises";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { supabase } from "../../queries/client.js";
import { saveRows } from "../../queries/saveRows.js";
import { buildClassificationInstruction } from "../../prompts/titleClassification.js";

const PAGE_SIZE = 1_000;
const GEMINI_BATCH_SIZE = 150; // titles classified per Gemini request.
const GEMINI_REQUEST_INTERVAL_MS = 1_000;
const MAX_STANDARD_TITLES = 5;

interface StandardTitle {
  id: string;
  name: string;
}

// raw title -> ids of its standard titles (after gemini attribution)
export type TitleMapping = Map<string, string[]>;

// Sorted by name so the label list, and with it the prompt prefix Gemini caches, is identical across requests.
async function loadStandardTitles(): Promise<StandardTitle[]> {
  const titles: StandardTitle[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("standard_titles")
      .select("id, name")
      .order("name")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load standard titles: ${error.message}`);

    titles.push(...(data as StandardTitle[]));
    if (data.length < PAGE_SIZE) break;
  }
  return titles;
}

// Saves Gemini's mappings to title_synonyms so it returns: custom_title -> ["standard_title_1", "standard_title_2"...]
// A failed batch is added to errors and retried on the next run and there is 1 retry 15 mins apart.
export async function classifyWithGemini(
  titles: string[],
  errors: string[],
): Promise<TitleMapping> {
  const mapping: TitleMapping = new Map(); // custom_title -> ["standard_title_1", "standard_title_2"...]
  const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    errors.push(
      `GEMINI_API_KEY and GEMINI_MODEL must be set, ${titles.length} titles left unlinked`,
    );
    return mapping;
  }
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

  const labels = await loadStandardTitles();
  // The numbered label list goes first and is identical on every request, to use cache cost-saving.
  const systemInstruction = buildClassificationInstruction(
    labels,
    MAX_STANDARD_TITLES,
  );

  for (let start = 0; start < titles.length; start += GEMINI_BATCH_SIZE) {
    const batch = titles.slice(start, start + GEMINI_BATCH_SIZE);
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);

    try {
      const answers = await requestClassification(
        ai,
        GEMINI_MODEL,
        systemInstruction,
        batch,
      );
      const batchMapping: TitleMapping = new Map();
      for (const [titleIndex, labelIndexes] of answers) {
        const title = batch[titleIndex];
        if (title === undefined || batchMapping.has(title)) continue;
        // Gets the ids of standard_titles from the ones queried from the db.
        const ids = [
          ...new Set(
            labelIndexes
              .filter((i) => i >= 0 && i < labels.length) // See if the index satisfies the boundary condition.
              .map((i) => labels[i].id),
          ),
        ].slice(0, MAX_STANDARD_TITLES); // more defensive checks to avoid more than 5 titles.
        if (ids.length > 0) batchMapping.set(title, ids);
      }

      // custom_title : [standard_title1_id, standard_title2_id...]
      const synonyms = [...batchMapping].flatMap(([title, ids]) =>
        ids.map((standard_title_id, i) => ({
          title,
          standard_title_id,
          rank: i + 1,
        })),
      );

      // Saved to title_synoyms with rank
      const saveError = await saveRows(
        "title_synonyms",
        synonyms,
        "title,standard_title_id",
      );
      if (saveError) errors.push(`saving Gemini titles failed: ${saveError}`);
      for (const [title, ids] of batchMapping) mapping.set(title, ids);
    } catch (err) {
      errors.push(
        `Gemini batch ${start / GEMINI_BATCH_SIZE + 1}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return mapping;
}

// Returns { "job_title_index_in_batch": ["standard_title_index_1", "standard_title_index_2"...] ...}
async function requestClassification(
  ai: GoogleGenAI,
  model: string,
  systemInstruction: string,
  titles: string[],
): Promise<Map<number, number[]>> {
  const response = await ai.models.generateContent({
    model,
    contents: `Job titles:\n${titles.map((title, i) => `${i}: ${title}`).join("\n")}`,
    config: {
      systemInstruction,
      temperature: 0,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }, // reduce token usage
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            t: { type: Type.INTEGER },
            l: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          },
          required: ["t", "l"],
        },
      },
    },
  });

  const parsed = JSON.parse(response.text ?? "") as {
    t: number;
    l: number[];
  }[];
  return new Map(parsed.map(({ t, l }) => [t, l]));
}
