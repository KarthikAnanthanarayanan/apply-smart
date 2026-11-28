import { setTimeout as sleep } from "node:timers/promises";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { supabase } from "../../queries/client.js";
import { saveRows } from "../../queries/saveRows.js";

const PAGE_SIZE = 1_000;
const GEMINI_BATCH_SIZE = 150; // titles classified per Gemini request.
const GEMINI_REQUEST_INTERVAL_MS = 1_000;
const MAX_STANDARD_TITLES = 5;
const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";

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

// Saves Gemini's mappings to title_synonyms. A failed batch is added to errors and retried on the next run.
export async function classifyWithGemini(
  titles: string[],
  errors: string[],
): Promise<TitleMapping> {
  const mapping: TitleMapping = new Map();
  const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
  if (!GEMINI_API_KEY) {
    errors.push(
      `GEMINI_API_KEY is not set, ${titles.length} titles left unlinked`,
    );
    return mapping;
  }
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  const model = GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  const labels = await loadStandardTitles();
  // The numbered label list goes first and is identical on every request, so Gemini's implicit
  // prompt caching bills it at the cached rate after the first batch.
  const systemInstruction =
    `ESCO occupations:\n${labels.map((label, i) => `${i}: ${label.name}`).join("\n")}\n\n` +
    "You map job titles to the ESCO occupations above. For each numbered job title, return the numbers " +
    "of only the occupations a recruiter would treat as the same job, best first, usually 1 or 2 and " +
    `never more than ${MAX_STANDARD_TITLES}. Ignore seniority, team names and locations. Return an empty ` +
    "list when none is a strong fit (e.g. talent pools, general applications).";

  for (let start = 0; start < titles.length; start += GEMINI_BATCH_SIZE) {
    const batch = titles.slice(start, start + GEMINI_BATCH_SIZE);
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);

    try {
      const answers = await requestClassification(
        ai,
        model,
        systemInstruction,
        batch,
      );
      const batchMapping: TitleMapping = new Map();
      for (const [titleIndex, labelIndexes] of answers) {
        const title = batch[titleIndex];
        if (title === undefined || batchMapping.has(title)) continue;
        const ids = [
          ...new Set(
            labelIndexes
              .filter((i) => Number.isInteger(i) && i >= 0 && i < labels.length)
              .map((i) => labels[i]!.id),
          ),
        ].slice(0, MAX_STANDARD_TITLES);
        if (ids.length > 0) batchMapping.set(title, ids);
      }

      const synonyms = [...batchMapping].flatMap(([title, ids]) =>
        ids.map((standard_title_id, i) => ({
          title,
          standard_title_id,
          rank: i + 1,
        })),
      );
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

// Returns job title index -> label indexes, as Gemini answered them (unvalidated).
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
      // Gemini 3 models think by default and bill thinking tokens as output; this lookup doesn't need it.
      ...(model.startsWith("gemini-3") && {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      }),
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

  const parsed: unknown = JSON.parse(response.text ?? "");
  if (!Array.isArray(parsed)) throw new Error("response is not a JSON array");

  const answers = new Map<number, number[]>();
  for (const item of parsed as { t?: unknown; l?: unknown }[]) {
    if (typeof item.t !== "number" || !Array.isArray(item.l)) continue;
    answers.set(
      item.t,
      item.l.filter((i): i is number => typeof i === "number"),
    );
  }
  return answers;
}
