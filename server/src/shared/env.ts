import "../../../database/env.js";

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

const [geminiApiKey, geminiModel, prospleClientId, prospleClientSecret] = requireEnv(
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "PROSPLE_CLIENT_ID",
  "PROSPLE_CLIENT_SECRET",
);
// Asked when GEMINI_MODEL refuses a request (429): a stable paid model that takes the same request, thinking level
// minimal included (gemini-3.8-flash and Gemini 4 refuse minimal). "none": no fallback.
const fallback = process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.6-flash";

// Every tuning setting, documented in project/config/env/server/.env.example (connection and deployment settings, such
// as DATABASE_URL and CORS_ORIGINS, are read where they're used). Read once when the process starts, so a missing
// or unusable one stops the API or worker straight away instead of failing a nightly step or a user's request later.
// Plain values: a test changes one by assigning to it.
export const settings = {
  geminiApiKey,
  geminiModel,
  geminiFallbackModel: fallback.toLowerCase() === "none" || fallback === geminiModel ? null : fallback,
  geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-2",
  geminiRequestTimeoutMs: readPositiveInt("GEMINI_REQUEST_TIMEOUT_MS") ?? 120_000,
  geminiEmbedTextsPerMinute: readPositiveInt("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 1_000,
  // Paid Tier 1's binding limit is its spend limit of $10 per rolling 10 minutes: 150 parse requests a minute at
  // Flash-Lite's worst case (a 30,000 character resume, about $0.004 a request) is $6, leaving the rest for embeddings.
  geminiGenerateRequestsPerMinute: readPositiveInt("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? 150,
  // Every parse the worker runs at once (resumeParseConcurrency) can be in flight, with room to spare.
  geminiGenerateMaxInFlight: readPositiveInt("GEMINI_GENERATE_MAX_IN_FLIGHT") ?? 60,
  // Resumes the worker parses at once, each a different user's: 50 people uploading together each wait only for
  // their own parse. Kept at or below geminiGenerateMaxInFlight.
  resumeParseConcurrency: readPositiveInt("RESUME_PARSE_CONCURRENCY") ?? 50,
  ingestLimit: readPositiveInt("INGEST_LIMIT"),
  // A pause between batches of saved jobs, for a one-off run that mustn't crowd a small database (0: none).
  ingestSavePauseMs: readPositiveInt("INGEST_SAVE_PAUSE_MS") ?? 0,
  ingestSaveBatchSize: readPositiveInt("INGEST_SAVE_BATCH_SIZE") ?? 50,
  // At most this many companies of one board synced at once, for a database too small for withBoardTurn's (null: no cap).
  syncConcurrencyMax: readPositiveInt("SYNC_CONCURRENCY_MAX"),
  syncInsertBatchSize: readPositiveInt("SYNC_INSERT_BATCH_SIZE") ?? 500,
  syncOwnHostConcurrency: readPositiveInt("SYNC_OWN_HOST_CONCURRENCY") ?? 5,
  syncStartIntervalMs: readPositiveInt("SYNC_START_INTERVAL_MS") ?? 1_000,
  syncJobExpireMinutes: readPositiveInt("SYNC_JOB_EXPIRE_MINUTES") ?? 120,
  syncJobRetryDelayMinutes: readPositiveInt("SYNC_JOB_RETRY_DELAY_MINUTES") ?? 15,
  syncJobsKeptDays: readPositiveInt("SYNC_JOBS_KEPT_DAYS") ?? 2,
  boardRequestTimeoutMs: readPositiveInt("BOARD_REQUEST_TIMEOUT_MS") ?? 15_000,
  boardRequestRetries: readPositiveInt("BOARD_REQUEST_RETRIES") ?? 5,
  boardPageIntervalMs: readPositiveInt("BOARD_PAGE_INTERVAL_MS") ?? 1_000,
  prospleClientId,
  prospleClientSecret,
};
