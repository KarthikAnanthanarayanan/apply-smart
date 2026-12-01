import type {
  GenerateContentParameters,
  GenerateContentResponse,
} from "@google/genai";
import { geminiSettings, numberSettings } from "../../../shared/env.js";
import { dailyLimitResetsAt } from "./dailyQuota.js";
import { isOnDemand } from "./gate.js";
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

// When generation stops being refused, while the day's quota (or, for background work, its budget) is used up: nightly
// steps check this to stop quietly and leave the rest for the next night. Null while requests may go.
export function generationPausedUntil(): number | null {
  return dailyLimitResetsAt("generation", isOnDemand() ? null : limits().backgroundPerDay);
}
