import { generationLimits, generationModels } from "../ai/llm/client/generationSettings.js";
import { geminiMode } from "../ai/llm/client/mode.js";

// An optional whole-number setting: null when unset or blank, an error naming it when it isn't a positive integer.
export function readPositiveInt(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${process.env[name]}"`);
  }
  return value;
}

// The values of required settings, in order, or an error naming every one that's unset or blank.
export function requireEnv<const Names extends readonly string[]>(...names: Names): { [K in keyof Names]: string } {
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. ` +
        "Set it in project/config/env/server/.env.local or .env.production (see project/config/env/server/.env.example).",
    );
  }
  return names.map((name) => process.env[name]!.trim()) as { [K in keyof Names]: string };
}

// Optional number settings with their defaults (documented in project/config/env/server/.env.example). Read on every use, so a test can change one.
// Generation's limits (paid Tier 1) are read by ai/llm/client/generationSettings.ts, and the parse concurrency by
// resumes/parseConcurrency.ts; checkSettings checks them too.
export const numberSettings = {
  geminiRequestTimeoutMs: () => readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? 120_000,
  geminiEmbedTextsPerMinute: () => readPositiveInt("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 1_000,
  ingestLimit: () => readPositiveInt("INGEST_LIMIT"),
  // A pause between batches of saved jobs, for a one-off run that mustn't crowd a small database (unset: none).
  ingestSavePauseMs: () => readPositiveInt("INGEST_SAVE_PAUSE_MS") ?? 0,
  // At most this many companies of one board synced at once, for a database too small for SYNC_CONCURRENCY (unset: no cap).
  syncConcurrencyMax: () => readPositiveInt("SYNC_CONCURRENCY_MAX"),
  activeUserDays: () => readPositiveInt("ACTIVE_USER_DAYS") ?? 14,
};

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2";

interface GeminiSettings {
  apiKey: string;
  model: string;
  embeddingModel: string;
}

let gemini: GeminiSettings | undefined;

export function geminiSettings(): GeminiSettings {
  gemini ??= readGeminiSettings();
  return gemini;
}

export function readGeminiSettings(): GeminiSettings {
  // Mock and replay runs never reach Google, so they need no key or model.
  const offline = ["mock", "replay"].includes(geminiMode());
  const [apiKey, model] = offline
    ? [process.env.GEMINI_API_KEY?.trim() || "offline", process.env.GEMINI_MODEL?.trim() || "offline"]
    : requireEnv("GEMINI_API_KEY", "GEMINI_MODEL");
  return {
    apiKey,
    model,
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL,
  };
}

// The worker and API call this at startup, so a missing or unusable setting stops them straight away instead of
// failing a nightly step or a user's request later.
export function checkSettings(): void {
  geminiSettings();
  for (const read of Object.values(numberSettings)) read();
  generationLimits(); // GEMINI_GENERATE_REQUESTS_PER_MINUTE, GEMINI_GENERATE_MAX_IN_FLIGHT
  generationModels(); // GEMINI_FALLBACK_MODEL
  readPositiveInt("RESUME_PARSE_CONCURRENCY");
}
