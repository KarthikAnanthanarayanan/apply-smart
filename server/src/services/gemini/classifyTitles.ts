import { setTimeout as sleep } from "node:timers/promises";
import {
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { supabase } from "../../../../database/queries/client.js";
import { saveRows } from "../../../../database/queries/saveRows.js";
import {
  lookupStandardSynonyms,
  type TitleMapping,
} from "../../../../database/queries/titleSynonyms.js";
import { buildClassificationInstruction } from "../../prompts/titleClassification.js";
import { runBatch } from "./batch.js";
import { generateContent } from "./client.js";

const PAGE_SIZE = 1_000;
const GEMINI_BATCH_SIZE = 150; // titles classified per Gemini request.
const GEMINI_REQUEST_INTERVAL_MS = 1_000;
const MAX_STANDARD_TITLES = 5;

interface StandardTitle {
  id: string;
  name: string;
}

// Loads all standard title from standard_titles lib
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

// custom_title -> [standard_title_id, ...].
export async function classifyWithGemini(
  titles: string[],
  errors: string[],
  useBatchApi = false, // nightly: one Batch API job, falling back to live requests if it fails
): Promise<TitleMapping> {
  const mapping: TitleMapping = new Map(); // custom_title -> ["standard_title_1", "standard_title_2"...]
  const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    errors.push(
      `GEMINI_API_KEY and GEMINI_MODEL must be set, ${titles.length} titles left unlinked`,
    );
    return mapping;
  }

  const labels = await loadStandardTitles();
  const idsByName = new Map(
    labels.map((label) => [normaliseName(label.name), label.id]),
  );
  // The numbered label list goes first and is identical on every request, CACHE!
  const systemInstruction = buildClassificationInstruction(
    labels,
    MAX_STANDARD_TITLES,
  );

  const batchAnswers = useBatchApi
    ? await classifyInBatch(systemInstruction, titles)
    : [];

  for (let start = 0; start < titles.length; start += GEMINI_BATCH_SIZE) {
    const batch = titles.slice(start, start + GEMINI_BATCH_SIZE);
    const batched = batchAnswers[start / GEMINI_BATCH_SIZE];
    if (start > 0 && !batched) await sleep(GEMINI_REQUEST_INTERVAL_MS);

    try {
      const answers =
        batched ?? (await requestClassification(systemInstruction, batch));
      const offList = [...answers.values()]
        .flat()
        .map(normaliseName)
        .filter((name) => name !== "" && !idsByName.has(name));
      const synonymIds = await lookupStandardSynonyms([...new Set(offList)]);
      const batchMapping: TitleMapping = new Map();
      for (const [titleIndex, labelNames] of answers) {
        const title = batch[titleIndex];
        if (title === undefined || batchMapping.has(title)) continue;
        const ids = [
          ...new Set(
            labelNames.flatMap((name) => {
              const key = normaliseName(name);
              const exact = idsByName.get(key);
              return exact ? [exact] : (synonymIds.get(key) ?? []);
            }),
          ),
        ].slice(0, MAX_STANDARD_TITLES);
        if (ids.length > 0) batchMapping.set(title, ids);
      }

      // custom_title : [standard_title1_id, standard_title2_id...]
      const synonyms = [...batchMapping].flatMap(([title, ids]) =>
        ids.map((standard_title_id, i) => ({
          title,
          standard_title_id,
          rank: i + 1, // gemini already returns in order order of msot to least match
          source: "gemini",
        })),
      );

      // Saved to title_synonyms with rank
      const saveError = await saveRows(
        "title_synonyms",
        synonyms,
        "title,standard_title_id",
      );
      if (saveError) errors.push(`saving Gemini titles failed: ${saveError}`);
      for (const [title, ids] of batchMapping) mapping.set(title, ids);

      // Titles Gemini answered for but found no standard title for wait a week before they're sent again.
      const lastTried = new Date().toISOString();
      const unmatched = batch
        .filter((title) => !batchMapping.has(title))
        .map((title) => ({ title, last_tried: lastTried }));
      const unmatchedError = await saveRows(
        "unmatched_titles",
        unmatched,
        "title",
        true,
      );
      if (unmatchedError)
        errors.push(`saving unmatched titles failed: ${unmatchedError}`);
    } catch (err) {
      errors.push(
        `Gemini batch ${start / GEMINI_BATCH_SIZE + 1}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return mapping;
}

// Each chunk's answers from one Batch API job; a chunk is missing when its request failed, or all are when the job did.
async function classifyInBatch(
  systemInstruction: string,
  titles: string[],
): Promise<(Map<number, string[]> | undefined)[]> {
  const chunks: string[][] = [];
  for (let start = 0; start < titles.length; start += GEMINI_BATCH_SIZE)
    chunks.push(titles.slice(start, start + GEMINI_BATCH_SIZE));
  try {
    const responses = await runBatch(
      chunks.map((chunk) => classificationRequest(systemInstruction, chunk)),
      { displayName: "tag-job-titles" },
    );
    return responses.map((response, i) => {
      if (response instanceof Error) {
        console.warn(`Gemini batch ${i + 1} failed in the Batch API, retrying live: ${response.message}`);
        return undefined;
      }
      try {
        return parseClassification(response);
      } catch (err) {
        console.warn(`Gemini batch ${i + 1} answer unreadable, retrying live: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
    });
  } catch (err) {
    console.warn(`Batch API failed, classifying live instead: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

// { job_title_index_in_batch: ["standard title name 1", "standard title name 2"...] ...}
async function requestClassification(
  systemInstruction: string,
  titles: string[],
): Promise<Map<number, string[]>> {
  return parseClassification(
    await generateContent(classificationRequest(systemInstruction, titles)),
  );
}

function classificationRequest(
  systemInstruction: string,
  titles: string[],
): Omit<GenerateContentParameters, "model"> & { contents: string } {
  return {
    contents: `Job titles:\n${titles.map((title, i) => `${i}: ${title}`).join("\n")}`,
    config: {
      systemInstruction,
      temperature: 0,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            t: { type: Type.INTEGER },
            l: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ["t", "l"],
        },
      },
    },
  };
}

function parseClassification(
  response: GenerateContentResponse,
): Map<number, string[]> {
  const parsed = JSON.parse(response.text ?? "") as {
    t: number;
    l: string[];
  }[];
  return new Map(parsed.map(({ t, l }) => [t, l]));
}

// Standard title names and title_synonyms titles are compared lower-cased and trimmed.
function normaliseName(name: string): string {
  return name.trim().toLowerCase();
}
