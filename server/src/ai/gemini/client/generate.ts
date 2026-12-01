import type {
  GenerateContentParameters,
  GenerateContentResponse,
} from "@google/genai";
import { geminiSettings, readPositiveInt } from "../../../shared/env.js";
import { withRetries, type WorkLimits } from "./retries.js";

// Passes in limit function into withRetries
function limits(): WorkLimits {
  return {
    perMinute: readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? 15,
    backgroundPerDay:
      readPositiveInt("GEMINI_GENERATE_BACKGROUND_REQUESTS_PER_DAY") ?? 400,
  };
}

export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
): Promise<GenerateContentResponse> {
  const { model } = geminiSettings();
  return withRetries("generation", 1, limits(), (ai) =>
    ai.models.generateContent({ ...params, model }),
  );
}
