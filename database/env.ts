import path from "node:path";
import dotenv from "dotenv";

// Which project/config/env/server/.env.<name> the server, worker, scripts and tests load: local (the Docker Supabase) unless
// APP_ENV names production. Imported for its side effect before anything reads process.env or connects.
export const appEnv = process.env.APP_ENV?.trim() || "local";
if (appEnv !== "local" && appEnv !== "production") throw new Error(`APP_ENV must be local or production, got "${appEnv}"`);
export const envFile = path.resolve(import.meta.dirname, `../project/config/env/server/.env.${appEnv}`);

dotenv.config({ path: envFile, quiet: true });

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
  // Outside production every connection goes to the local Supabase: a stray production URL, from the env file or the
  // shell, stops the process here, before anything connects. A URL counts as local when every host it can send pg or fetch
  // to is 127.0.0.1 or localhost: a postgres URL's ?host= overrides the authority, and one without a host falls back to
  // PGHOST, so both count; an unparsable URL isn't local.
  const remote = ["SUPABASE_URL", "DATABASE_URL"].filter((name) => {
    const value = process.env[name]?.trim();
    if (!value) return false;
    const url = URL.parse(value);
    if (!url) return true;
    const hosts = [url.hostname, ...url.searchParams.getAll("host")];
    if (!url.hostname) hosts.push(process.env.PGHOST ?? "");
    return !hosts.every((host) => ["127.0.0.1", "localhost"].includes(host.toLowerCase()));
  });
  if (remote.length > 0) {
    throw new Error(
      `Refusing to start: ${remote.join(" and ")} point${remote.length > 1 ? "" : "s"} somewhere other than 127.0.0.1 or ` +
        `localhost, and APP_ENV isn't production. Outside production only the local Supabase may be used: fix ${envFile}` +
        ` (or unset the variable in your shell), or set APP_ENV=production explicitly to use production.`,
    );
  }
}
