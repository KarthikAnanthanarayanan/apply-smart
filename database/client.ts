import path from "node:path";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

// Validates whether supabase key is in repo so we can connect to it.
dotenv.config({ path: path.resolve(import.meta.dirname, "../server/.env") });

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;

// Worded as server/src/shared/env.ts requireEnv words it; this package can't import from the server.
const missing = [
  !SUPABASE_URL && "SUPABASE_URL",
  !SUPABASE_SERVICE_ROLE_KEY && "SUPABASE_SERVICE_ROLE_KEY",
].filter(Boolean);

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. ` +
      "Set it in server/.env (see server/.env.example).",
  );
}

// Remember the backend key bypasses RLS and never expose to the browser.
export const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
