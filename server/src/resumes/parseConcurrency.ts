import "../../../database/env.js";
import { readPositiveInt } from "../shared/env.js";

// How many resumes the worker parses at once, each a different user's (pg-boss's localConcurrency for parse-resume):
// 50 people uploading together each wait only for their own parse. Their Gemini requests then wait in one line, at
// most GEMINI_GENERATE_MAX_IN_FLIGHT at once (generationSettings.ts), so this stays at or below that.
export const DEFAULT_PARSE_CONCURRENCY = 50;

export const PARSE_CONCURRENCY = readPositiveInt("RESUME_PARSE_CONCURRENCY") ?? DEFAULT_PARSE_CONCURRENCY;
