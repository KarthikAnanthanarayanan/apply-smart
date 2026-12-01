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

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2";

export interface GeminiSettings {
  apiKey: string;
  model: string;
  embeddingModel: string;
}

let gemini: GeminiSettings | undefined;

// Read and checked on first use; the worker and API call this at startup so a missing setting stops them straight away
// instead of failing the first Gemini request.
export function geminiSettings(): GeminiSettings {
  gemini ??= readGeminiSettings();
  return gemini;
}

export function readGeminiSettings(): GeminiSettings {
  const missing = ["GEMINI_API_KEY", "GEMINI_MODEL"].filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. ` +
        "Add to server/.env (see server/.env.example).",
    );
  }
  return {
    apiKey: process.env.GEMINI_API_KEY!.trim(),
    model: process.env.GEMINI_MODEL!.trim(),
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL,
  };
}
