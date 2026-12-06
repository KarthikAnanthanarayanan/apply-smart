import path from "node:path";
import dotenv from "dotenv";

// Which project/config/env/server/.env.<name> the server, worker, scripts and tests load: local (the Docker Supabase) unless
// APP_ENV names production. Imported for its side effect before anything reads process.env or connects.
const ENVIRONMENTS = ["local", "production"] as const;
type AppEnv = (typeof ENVIRONMENTS)[number];

const named = process.env.APP_ENV?.trim() || "local";
if (!(ENVIRONMENTS as readonly string[]).includes(named)) {
  throw new Error(`APP_ENV must be local or production, got "${named}"`);
}
export const appEnv = named as AppEnv;
export const envFile = path.resolve(import.meta.dirname, `../project/config/env/server/.env.${appEnv}`);

dotenv.config({ path: envFile, quiet: true });

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

// True when every host the URL can send pg or fetch to is 127.0.0.1 or localhost. A postgres URL's ?host= overrides
// the authority, and one without a host falls back to PGHOST, so both count; an unparsable URL isn't local.
export function isLocalUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  const hosts = [url.hostname, ...url.searchParams.getAll("host")];
  if (!url.hostname) hosts.push(process.env.PGHOST ?? "");
  return hosts.every((host) => LOCAL_HOSTS.has(host.toLowerCase()));
}

// Outside production every connection goes to the local Supabase: a stray production URL, from the env file or the
// shell, stops the process here, before anything connects.
export function assertLocalConnections(env: NodeJS.ProcessEnv = process.env): void {
  const remote = ["SUPABASE_URL", "DATABASE_URL"].filter((name) => env[name]?.trim() && !isLocalUrl(env[name]!));
  if (remote.length === 0) return;
  throw new Error(
    `Refusing to start: ${remote.join(" and ")} point${remote.length > 1 ? "" : "s"} somewhere other than 127.0.0.1 or ` +
      `localhost, and APP_ENV isn't production. Outside production only the local Supabase may be used: fix ${envFile}` +
      ` (or unset the variable in your shell), or set APP_ENV=production explicitly to use production.`,
  );
}

if (appEnv === "production") {
  console.warn(
    [
      "",
      "################################################################",
      "##                                                            ##",
      "##   PRODUCTION  ·  APP_ENV=production  ·  PRODUCTION DATA    ##",
      "##                                                            ##",
      "################################################################",
      "",
    ].join("\n"),
  );
} else {
  assertLocalConnections();
}
