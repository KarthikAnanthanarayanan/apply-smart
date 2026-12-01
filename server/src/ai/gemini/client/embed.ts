import { isOnDemand } from "./gate.js";
import { readPositiveInt } from "../../../shared/env.js";
import { usableLimit } from "./pacing.js";
import { withRetries, type WorkLimits } from "./retries.js";

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2";
const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
export const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts

// Free tier, in texts (each counts as a request): 100 a minute and 1,000 a day, of which background work may use 800.
function limits(): WorkLimits {
  return {
    perMinute: readPositiveInt("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 100,
    backgroundPerDay:
      readPositiveInt("GEMINI_EMBED_BACKGROUND_TEXTS_PER_DAY") ?? 800,
    fillWindowOnBusy: true,
  };
}

// One embedding per text, in order. texts are already prefixed for their task (see embeddings.ts).
export async function embedContent(texts: string[]): Promise<number[][]> {
  if (texts.length > MAX_EMBED_TEXTS)
    throw new Error(`At most ${MAX_EMBED_TEXTS} texts per embedding request`);
  const model = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  // Each text is its own Content: gemini-embedding-2 merges the parts of one Content into a single embedding.
  const response = await withRetries(
    "embedding",
    texts.length,
    limits(),
    (ai) =>
      ai.models.embedContent({
        model,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
  );
  const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
  if (
    vectors.length !== texts.length ||
    vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)
  ) {
    throw new Error(
      `Gemini returned ${vectors.length} embeddings for ${texts.length} texts`,
    );
  }
  return vectors;
}

// Texts for embedding dynamcially changed per onDemand and background
export function embedBatchSize(): number {
  return isOnDemand()
    ? MAX_EMBED_TEXTS
    : Math.min(MAX_EMBED_TEXTS, usableLimit(limits().perMinute, false));
}
