import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { assertLocalUrls } from "../../../src/site/localOnly";

// The e2e tests run only against the local stack: they read project/config/env/server/.env.local and
// project/config/env/frontend/.env.local by name, never
// .env.production, and stop here, before Playwright starts a browser or the dev server, if any URL isn't local.
// config/playwright.config.ts imports this first.
const root = fileURLToPath(new URL("../../../..", import.meta.url));
const read = (file: string) => parse(readFileSync(`${root}${file}`));

export const serverEnv = read("project/config/env/server/.env.local");
export const frontendEnv = read("project/config/env/frontend/.env.local");
export const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";

assertLocalUrls(
  {
    "SUPABASE_URL (project/config/env/server/.env.local)": serverEnv.SUPABASE_URL,
    "DATABASE_URL (project/config/env/server/.env.local)": serverEnv.DATABASE_URL,
    "VITE_SUPABASE_URL (project/config/env/frontend/.env.local)": frontendEnv.VITE_SUPABASE_URL,
    "VITE_API_URL (project/config/env/frontend/.env.local)": frontendEnv.VITE_API_URL,
    E2E_BASE_URL: baseURL,
  },
  {
    required: ["SUPABASE_URL (project/config/env/server/.env.local)", "VITE_SUPABASE_URL (project/config/env/frontend/.env.local)"],
    context: "the e2e tests",
  },
);
