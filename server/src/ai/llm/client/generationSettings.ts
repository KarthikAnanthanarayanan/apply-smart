import { geminiSettings, readPositiveInt } from "../../../shared/env.js";
import type { LineLimits } from "./fairLine.js";

// Defaults for a paid Tier 1 project (project/config/env/server/.env.example has the sums). Tier 1's binding limit is its spend limit of
// $10 per rolling 10 minutes across the project: 150 parse requests a minute at Flash-Lite's worst case (a 30,000
// character resume, about $0.004 a request) is $6 per 10 minutes, leaving the rest for embeddings, which share the
// spend limit but not the per-model request limits.
export const DEFAULT_GENERATE_REQUESTS_PER_MINUTE = 150;
// Every parse the worker runs at once (RESUME_PARSE_CONCURRENCY) can be in flight, with room to spare.
export const DEFAULT_GENERATE_MAX_IN_FLIGHT = 60;
// Asked when GEMINI_MODEL refuses a request (429): a stable paid model that takes the same request, thinking level
// minimal included (gemini-3.8-flash and Gemini 4 refuse minimal).
const DEFAULT_FALLBACK_MODEL = "gemini-3.6-flash";

// Read on every use, so a test can change them.
export function generationLimits(): LineLimits {
  return {
    maxInFlight: readPositiveInt("GEMINI_GENERATE_MAX_IN_FLIGHT") ?? DEFAULT_GENERATE_MAX_IN_FLIGHT,
    perWindow: readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? DEFAULT_GENERATE_REQUESTS_PER_MINUTE,
  };
}

// The models a generation request goes to in turn: GEMINI_MODEL, then GEMINI_FALLBACK_MODEL ("none": no fallback).
export function generationModels(): string[] {
  const { model } = geminiSettings();
  const fallback = process.env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL;
  return fallback.toLowerCase() === "none" || fallback === model ? [model] : [model, fallback];
}
