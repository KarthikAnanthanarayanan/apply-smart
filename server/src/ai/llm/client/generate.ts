import { setTimeout as sleep } from "node:timers/promises";
import type { GenerateContentParameters, GenerateContentResponse } from "@google/genai";
import { geminiClient } from "./client.js";
import { checkDailyQuota, dailyLimitResetsAt, useUpDailyQuota } from "./dailyQuota.js";
import { GeminiBusyError, GeminiDailyQuotaError, GeminiRefusedError } from "./errors.js";
import { FairLine, type Requester } from "./fairLine.js";
import { generationLimits, generationModels } from "./generationSettings.js";
import { retryAfterMs, retryDelayMs } from "./retries.js";

const QUICK_RETRY_MS = 1_000; // the one quick retry of a refused (429) request, when Gemini doesn't say how long to wait
const MAX_QUICK_RETRY_MS = 5_000; // a 429 asking for a longer wait goes to the fallback model straight away
const MAX_BUSY_ATTEMPTS = 4; // an overloaded model (503) is retried with backoff: 2s, 4s, 8s

// Every generation request in this process waits its turn here (fairLine.ts): at most GEMINI_GENERATE_MAX_IN_FLIGHT at
// once and GEMINI_GENERATE_REQUESTS_PER_MINUTE a minute, one per user, first tries before retries.
const line = new FairLine(generationLimits);

let unnamed = 0;

// Asks GEMINI_MODEL; when it refuses (429) after one quick retry, asks GEMINI_FALLBACK_MODEL with the same request.
// Throws GeminiRefusedError when every model refused, GeminiDailyQuotaError when every model's daily quota is used up.
export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
  requester: Requester = { key: `unnamed:${++unnamed}` },
): Promise<GenerateContentResponse> {
  const models = generationModels();
  const refusals: Error[] = [];
  for (const [index, model] of models.entries()) {
    try {
      return await generateWith(model, params, index === 0 ? requester : { ...requester, again: true });
    } catch (err) {
      if (!isRefusal(err)) throw err;
      refusals.push(err);
      const next = models[index + 1];
      // A daily quota is logged once, when it's used up (dailyQuota.ts).
      if (next && err instanceof GeminiBusyError) console.warn(`Gemini refused ${model} (HTTP 429), asking ${next}`);
    }
  }
  if (refusals.every((err) => err instanceof GeminiDailyQuotaError)) {
    throw new GeminiDailyQuotaError("generation", Math.min(...refusals.map((err) => (err as GeminiDailyQuotaError).resetsAt)));
  }
  throw new GeminiRefusedError(models, refusals.at(-1)!);
}

function isRefusal(err: unknown): err is GeminiDailyQuotaError | GeminiBusyError {
  return err instanceof GeminiDailyQuotaError || (err instanceof GeminiBusyError && err.status === 429);
}

// One model: a 429 is retried once after a short wait, then thrown for the next model; a daily 429 is thrown at once
// and the model skipped until its quota resets; a 503 is retried with backoff, as before.
async function generateWith(
  model: string,
  params: Omit<GenerateContentParameters, "model">,
  requester: Requester,
): Promise<GenerateContentResponse> {
  const ai = geminiClient();
  let retriedQuickly = false;
  for (let attempt = 1; ; attempt++) {
    checkDailyQuota("generation", model);
    try {
      // Waiting for a retry doesn't hold a place in the line, and the retry waits behind first tries.
      return await line.run(attempt === 1 ? requester : { ...requester, again: true }, () =>
        ai.models.generateContent({ ...params, model }),
      );
    } catch (err) {
      if (!(err instanceof GeminiBusyError)) throw err;
      const wait = retryAfterMs(err.retryAfter, err.body);
      if (err.status === 429) {
        if (err.daily) throw useUpDailyQuota("generation", model);
        if (retriedQuickly || (wait ?? 0) > MAX_QUICK_RETRY_MS) throw err;
        retriedQuickly = true;
        await sleep(wait ?? QUICK_RETRY_MS);
        continue;
      }
      if (attempt >= MAX_BUSY_ATTEMPTS) throw err;
      await sleep(retryDelayMs(attempt, wait));
    }
  }
}

// When generation stops being refused, while every model's daily quota is used up. Null while requests may go.
export function generationPausedUntil(): number | null {
  const resets = generationModels().map((model) => dailyLimitResetsAt("generation", model));
  return resets.every((at) => at !== null) ? Math.min(...(resets as number[])) : null;
}

// The line's state, for tests and logs.
export function generationLine(): { inFlight: number; sentInWindow: number; waiting: number } {
  return line.stats();
}
