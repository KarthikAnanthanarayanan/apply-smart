import type { GenerateContentParameters, GenerateContentResponse } from "@google/genai";
import { readPositiveInt } from "../../../shared/env.js";
import { withRetries, type WorkLimits } from "./shared.js";

// Free tier, in requests, for gemini-3.1-flash-lite: 15 a minute and 500 a day, of which background work may use 400.
// Google's docs show per-model limits only in AI Studio (aistudio.google.com/rate-limit), and 500 a day is from a
// free-tier project's report there, not the docs: check it, and these, when GEMINI_MODEL changes.
function limits(): WorkLimits {
  return {
    perMinute: readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? 15,
    backgroundPerDay: readPositiveInt("GEMINI_GENERATE_BACKGROUND_REQUESTS_PER_DAY") ?? 400,
  };
}

export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
): Promise<GenerateContentResponse> {
  const { GEMINI_MODEL } = process.env;
  if (!GEMINI_MODEL) throw new Error("GEMINI_MODEL must be set");
  return withRetries("generation", 1, limits(), (ai) =>
    ai.models.generateContent({ ...params, model: GEMINI_MODEL }),
  );
}
