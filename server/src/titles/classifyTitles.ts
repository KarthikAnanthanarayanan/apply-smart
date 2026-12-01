import { ThinkingLevel, Type } from "@google/genai";
import { loadStandardTitles } from "../../../database/queries/standardTitles.js";
import { clearUnmatched } from "../../../database/queries/titles.js";
import { saveRows } from "../../../database/queries/saveRows.js";
import {
  lookupStandardTitleIds,
  normaliseTitle,
  type TitleMapping,
} from "../../../database/queries/titleSynonyms.js";
import {
  buildClassificationInstruction,
  buildClassificationRequest,
} from "../ai/prompts/titleClassification.js";
import {
  generateContent,
  generationPausedUntil,
} from "../ai/llm/client/generate.js";
import { GeminiDailyQuotaError } from "../ai/llm/client/errors.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave, saveFailed } from "../shared/retrySave.js";

const GEMINI_BATCH_SIZE = 150; // titles attributed per Gemini request.
const MAX_STANDARD_TITLES = 5;

// custom_title -> [standard_title_id, ...].
export async function classifyWithGemini(
  titles: string[],
  errors: string[],
): Promise<TitleMapping> {
  const mapping: TitleMapping = new Map(); // custom_title -> ["standard_title_1", "standard_title_2"...]
  if (generationPausedUntil() !== null) {
    logCarriedOver(titles.length);
    return mapping;
  }
  const labels = await loadStandardTitles();
  const idsByName = new Map(
    labels.map((label) => [normaliseTitle(label.name), label.id]),
  );
  // The numbered label list goes first and is identical on every request, CACHE!
  const systemInstruction = buildClassificationInstruction(
    labels,
    MAX_STANDARD_TITLES,
  );

  for (let start = 0; start < titles.length; start += GEMINI_BATCH_SIZE) {
    const batch = titles.slice(start, start + GEMINI_BATCH_SIZE);

    try {
      const answers = await requestClassification(systemInstruction, batch);
      const offList = [...answers.values()]
        .flat()
        .map(normaliseTitle)
        .filter((name) => name !== "" && !idsByName.has(name)); // standard_titles returned that aren't standard titles
      const standardIdsByOffListName = await lookupStandardTitleIds([...new Set(offList)]); // fallback to lookup non-standard titles -> map them to standard_title
      const batchMapping: TitleMapping = new Map();
      for (const [titleIndex, labelNames] of answers) {
        const title = batch[titleIndex]; // title = custom_title
        if (title === undefined || batchMapping.has(title)) continue;
        const ids = [
          ...new Set(
            labelNames.flatMap((name) => {
              const key = normaliseTitle(name);
              const exact = idsByName.get(key);
              return exact ? [exact] : (standardIdsByOffListName.get(key) ?? []); // if its an exact standard_title, use it or use the mapping path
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
        })),
      );

      // Saved to title_synonyms with rank
      const saveError = await retrySave(
        () => saveRows("title_synonyms", synonyms, "title,standard_title_id"),
        saveFailed,
      );
      if (saveError) errors.push(`saving Gemini titles failed: ${saveError}`);
      else {
        // Set unmatched = null so they aren't retried by gemini and uselessly wasted!
        const clearErrors = await retrySave(
          () => clearUnmatched([...batchMapping.keys()]),
          (failures) => failures.length > 0,
        );
        for (const clearError of clearErrors)
          errors.push(`clearing matched titles failed: ${clearError}`);
      }
      for (const [title, ids] of batchMapping) mapping.set(title, ids);

      const lastTried = new Date().toISOString();
      const unmatched = unmatchedTitles(batch, answers, batchMapping).map(
        // stamp last tried for unmatched titles
        (title) => ({ title, unmatched_at: lastTried }),
      );
      const unmatchedError = await retrySave(
        () => saveRows("titles", unmatched, "title", true),
        saveFailed,
      );
      if (unmatchedError)
        errors.push(`saving unmatched titles failed: ${unmatchedError}`);
    } catch (err) {
      // The rest are tried again on a later run, once the quota resets.
      if (err instanceof GeminiDailyQuotaError) {
        logCarriedOver(titles.length - start);
        break;
      }
      errors.push(
        // parent object
        `Gemini batch ${start / GEMINI_BATCH_SIZE + 1}: ${errorMessage(err)}`,
      );
    }
  }
  return mapping;
}

function logCarriedOver(count: number): void {
  console.log(
    `Generation is used up for the day: ${count} titles wait for Gemini until the next run`,
  );
}

// The batch's titles Gemini answered for without a standard title. A title it left out of its answer (a cut-short or
// partial list) wasn't judged, so it's tried again on the next run rather than skipped for a week.
export function unmatchedTitles(
  batch: string[],
  answers: Map<number, string[]>,
  mapping: TitleMapping,
): string[] {
  return batch.filter((title, i) => answers.has(i) && !mapping.has(title));
}

// { job_title_index_in_batch: ["standard title name 1", "standard title name 2"...] ...}
async function requestClassification(
  systemInstruction: string,
  titles: string[],
): Promise<Map<number, string[]>> {
  const response = await generateContent({
    contents: buildClassificationRequest(titles),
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
  });

  const parsed = JSON.parse(response.text ?? "") as {
    t: number;
    l: string[];
  }[];
  return new Map(parsed.map(({ t, l }) => [t, l]));
}
