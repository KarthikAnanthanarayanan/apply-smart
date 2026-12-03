import path from "node:path";

// Where Gemini requests go, from GEMINI_MODE:
//   live (the default): the real API
//   mock: answered here, deterministically and without the network (fakeGemini.ts)
//   record: the real API, each answer saved as a fixture
//   replay: answered from the saved fixtures, failing loudly when one is missing
export const GEMINI_MODES = ["live", "mock", "record", "replay"] as const;
export type GeminiMode = (typeof GEMINI_MODES)[number];

export function geminiMode(env: NodeJS.ProcessEnv = process.env): GeminiMode {
  const raw = env.GEMINI_MODE?.trim().toLowerCase() || "live";
  if (!(GEMINI_MODES as readonly string[]).includes(raw)) {
    throw new Error(`GEMINI_MODE must be one of ${GEMINI_MODES.join(", ")}, got "${env.GEMINI_MODE}"`);
  }
  // Production answers real users: a fake or replayed answer there would be saved as their real one.
  if (raw !== "live" && env.APP_ENV?.trim() === "production") {
    throw new Error(`GEMINI_MODE=${raw} is for local runs only: production must use the real Gemini API`);
  }
  return raw as GeminiMode;
}

// Whether requests in this mode reach Google, and so cost money and count against GEMINI_REAL_CALL_CAP.
export function sendsRealRequests(mode: GeminiMode): boolean {
  return mode === "live" || mode === "record";
}

export function fixtureDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.GEMINI_FIXTURE_DIR?.trim() || path.resolve(import.meta.dirname, "../../../../test/fixtures/gemini"));
}
