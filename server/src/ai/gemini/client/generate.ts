import type {
  GenerateContentParameters,
  GenerateContentResponse,
} from "@google/genai";
import { geminiSettings, numberSettings } from "../../../shared/env.js";
import { withRetries, type WorkLimits } from "./retries.js";

// Passes in limit function into withRetries
function limits(): WorkLimits {
  return {
    perMinute: numberSettings.geminiGenerateRequestsPerMinute(),
    backgroundPerDay: numberSettings.geminiGenerateBackgroundRequestsPerDay(),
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
