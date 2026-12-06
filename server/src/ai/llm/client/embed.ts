import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import { geminiClient } from "./client.js";
import { isOnDemand } from "./gate.js";
import { geminiMode } from "./mode.js";
import { geminiSettings, numberSettings } from "../../../shared/env.js";
import { usableLimit } from "./pacing.js";
import { withRetries, type WorkLimits } from "./retries.js";

export const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts

// we are capped by the free tier: 100 a minute and 1,000 a day, of which background work may use 800.
function limits(): WorkLimits {
  return {
    perMinute: numberSettings.geminiEmbedTextsPerMinute(),
    fillWindowOnBusy: true,
  };
}

// One embedding per text, all at once through Gemini's Batch API: half the price of embedContent, answered within
// minutes to hours, so only nightly work waits on it. Offline modes (mock, replay) answer through embedContent.
const BATCH_POLL_MS = 30_000;
const BATCH_DONE = new Set<string>([
  JobState.JOB_STATE_SUCCEEDED,
  JobState.JOB_STATE_FAILED,
  JobState.JOB_STATE_CANCELLED,
  JobState.JOB_STATE_EXPIRED,
]);

export async function embedByBatch(texts: string[], pollMs = BATCH_POLL_MS): Promise<number[][]> {
  if (texts.length === 0) return [];
  const mode = geminiMode();
  if (mode === "mock" || mode === "replay") {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += MAX_EMBED_TEXTS)
      vectors.push(...(await embedContent(texts.slice(start, start + MAX_EMBED_TEXTS))));
    return vectors;
  }
  const ai = geminiClient();
  let job = await ai.batches.createEmbeddings({
    model: geminiSettings().embeddingModel,
    src: {
      inlinedRequests: {
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      },
    },
  });
  while (!BATCH_DONE.has(job.state ?? "")) {
    await sleep(pollMs);
    job = await ai.batches.get({ name: job.name! });
  }
  if (job.state !== JobState.JOB_STATE_SUCCEEDED)
    throw new Error(`Gemini batch ${job.name} ended ${job.state}: ${job.error?.message ?? "no reason given"}`);
  const vectors = (job.dest?.inlinedEmbedContentResponses ?? []).map((r) => r.response?.embedding?.values ?? []);
  if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`Gemini batch ${job.name} returned ${vectors.length} embeddings for ${texts.length} texts`);
  }
  return vectors;
}

// One embedding per text
export async function embedContent(texts: string[]): Promise<number[][]> {
  if (texts.length > MAX_EMBED_TEXTS) throw new Error(`At most ${MAX_EMBED_TEXTS} texts per embedding request`);
  const model = geminiSettings().embeddingModel;
  const response = await withRetries("embedding", texts.length, limits(), (ai) =>
    ai.models.embedContent({
      model,
      contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
      config: { outputDimensionality: EMBEDDING_DIMENSIONS },
    }),
  );
  const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
  if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`Gemini returned ${vectors.length} embeddings for ${texts.length} texts`);
  }
  return vectors;
}

// Texts for embedding dynamcially changed per onDemand and background
export function embedBatchSize(): number {
  return isOnDemand() ? MAX_EMBED_TEXTS : Math.min(MAX_EMBED_TEXTS, usableLimit(limits().perMinute, false));
}
