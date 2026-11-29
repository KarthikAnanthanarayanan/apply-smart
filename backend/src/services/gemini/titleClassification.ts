// The checks on Gemini's title classification answers. No database or network access, so they can be
// unit-tested. The prompt itself is in src/prompts/titleClassification.ts.

export const MAX_STANDARD_TITLES = 5;

export interface StandardTitle {
  id: string;
  name: string;
}

// raw title -> ids of its standard titles, best first (after gemini attribution)
export type TitleMapping = Map<string, string[]>;

// Gemini's answer as returned: job title index -> label indexes, best first.
export type ClassificationAnswers = Map<number, number[]>;

// Keeps only answers that point at a title in the batch and labels in the list, deduplicated, best first,
// at most MAX_STANDARD_TITLES per title. Titles left with no labels are left out.
export function toTitleMapping(
  batch: string[],
  answers: ClassificationAnswers,
  labels: StandardTitle[],
): TitleMapping {
  const mapping: TitleMapping = new Map();
  for (const [titleIndex, labelIndexes] of answers) {
    const title = batch[titleIndex];
    if (title === undefined || mapping.has(title)) continue;
    const ids = [
      ...new Set(
        labelIndexes
          .filter((i) => i >= 0 && i < labels.length)
          .map((i) => labels[i].id),
      ),
    ].slice(0, MAX_STANDARD_TITLES);
    if (ids.length > 0) mapping.set(title, ids);
  }
  return mapping;
}

// title_synonyms rows, rank 1 = Gemini's best pick.
export function toSynonymRows(mapping: TitleMapping) {
  return [...mapping].flatMap(([title, ids]) =>
    ids.map((standard_title_id, i) => ({
      title,
      standard_title_id,
      rank: i + 1,
    })),
  );
}
