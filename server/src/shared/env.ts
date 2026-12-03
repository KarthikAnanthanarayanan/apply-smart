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
        "Set it in server/.env (see server/.env.example).",
    );
  }
  return names.map((name) => process.env[name]!.trim()) as { [K in keyof Names]: string };
}

// Optional number settings with their defaults (documented in .env.example). Read on every use, so a test can change one.
// The Gemini defaults are the free tier's limits for Flash-Lite: 10 generation requests a minute and 500 a day.
// Each process counts only its own requests against them, so run one worker. The API is a second process, so the
// requests it sends when users confirm a profile come on top of the worker's.
export const numberSettings = {
  geminiRequestTimeoutMs: () => readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? 120_000,
  geminiGenerateRequestsPerMinute: () => readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? 10,
  // 300 of the 500 a day, leaving 200 for users: uploads, confirms and first scoring runs.
  geminiGenerateBackgroundRequestsPerDay: () => readPositiveInt("GEMINI_GENERATE_BACKGROUND_REQUESTS_PER_DAY") ?? 300,
  geminiEmbedTextsPerMinute: () => readPositiveInt("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 100,
  geminiEmbedBackgroundTextsPerDay: () => readPositiveInt("GEMINI_EMBED_BACKGROUND_TEXTS_PER_DAY") ?? 800,
  // Gemini scoring requests one user's run sends at once.
  scoringConcurrency: () => readPositiveInt("SCORING_CONCURRENCY") ?? 4,
  ingestLimit: () => readPositiveInt("INGEST_LIMIT"),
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
  const [apiKey, model] = requireEnv("GEMINI_API_KEY", "GEMINI_MODEL");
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
}
