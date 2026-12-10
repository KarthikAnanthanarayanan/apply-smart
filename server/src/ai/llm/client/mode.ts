// Where Gemini requests go, from GEMINI_MODE:
//   live (the default): the real API
//   mock: answered here, deterministically and without the network (fakeGemini.ts)
const GEMINI_MODES = ["live", "mock"] as const;
export type GeminiMode = (typeof GEMINI_MODES)[number];

export function geminiMode(env: NodeJS.ProcessEnv = process.env): GeminiMode {
  const raw = env.GEMINI_MODE?.trim().toLowerCase() || "live";
  if (!(GEMINI_MODES as readonly string[]).includes(raw)) {
    throw new Error(`GEMINI_MODE must be one of ${GEMINI_MODES.join(", ")}, got "${env.GEMINI_MODE}"`);
  }
  // Production answers real users: a fake answer there would be saved as their real one.
  if (raw !== "live" && env.APP_ENV?.trim() === "production") {
    throw new Error(`GEMINI_MODE=${raw} is for local runs only: production must use the real Gemini API`);
  }
  return raw as GeminiMode;
}
