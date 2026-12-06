import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

// Applies the migrations in database/migrations that migrations.schema_migrations hasn't recorded, in filename order,
// each in its own transaction with its record, stopping at the first that fails. Local by default:
//   npm run migrate                        the local Supabase (project/config/env/server/.env.local)
//   npm run migrate -- --env production    production (project/config/env/server/.env.production)
//   add --dry-run to list what would be applied without applying it.
// The record lives outside public, which PostgREST serves.

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../../database/migrations");

function parseArgs(argv: string[]): { env: string; dryRun: boolean } {
  let env = "local";
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--env") env = argv[++i] ?? "";
    else if (arg.startsWith("--env=")) env = arg.slice("--env=".length);
    else throw new Error(`Unknown argument "${arg}". Usage: npm run migrate -- [--env local|production] [--dry-run]`);
  }
  return { env, dryRun };
}

async function main(): Promise<void> {
  const { env, dryRun } = parseArgs(process.argv.slice(2));
  process.env.APP_ENV = env;
  const { appEnv, envFile } = await import("../../../database/env.js");
  const { DATABASE_URL } = process.env;
  if (!DATABASE_URL) throw new Error(`DATABASE_URL isn't set in ${envFile}`);

  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const { host, port } = client as unknown as { host: string; port: number };
    console.log(`Migrating ${appEnv} (${host}:${port})${dryRun ? ", dry run" : ""}`);
    await client.query(`create schema if not exists migrations;
      create table if not exists migrations.schema_migrations (
        filename   text primary key,
        applied_at timestamptz not null default now()
      );`);

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const recorded = new Set(
      (await client.query<{ filename: string }>("select filename from migrations.schema_migrations")).rows.map((r) => r.filename),
    );
    const pending = files.filter((f) => !recorded.has(f));
    if (pending.length === 0) {
      console.log(`Up to date: ${recorded.size} migrations recorded`);
      return;
    }
    for (const file of pending) {
      if (dryRun) {
        console.log(`would apply ${file}`);
        continue;
      }
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into migrations.schema_migrations (filename) values ($1)", [file]);
        await client.query("commit");
        console.log(`applied ${file}`);
      } catch (err) {
        await client.query("rollback");
        throw new Error(`${file} failed, nothing from it was applied: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
