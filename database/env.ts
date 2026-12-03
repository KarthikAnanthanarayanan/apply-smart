import path from "node:path";
import dotenv from "dotenv";

// Which server/.env.<name> the server, worker, scripts and tests load: local (the Docker Supabase) unless APP_ENV names
// production. Imported for its side effect before anything reads process.env.
const ENVIRONMENTS = ["local", "production"] as const;
export type AppEnv = (typeof ENVIRONMENTS)[number];

const named = process.env.APP_ENV?.trim() || "local";
if (!(ENVIRONMENTS as readonly string[]).includes(named)) {
  throw new Error(`APP_ENV must be local or production, got "${named}"`);
}
export const appEnv = named as AppEnv;
export const envFile = path.resolve(import.meta.dirname, `../server/.env.${appEnv}`);

dotenv.config({ path: envFile, quiet: true });
