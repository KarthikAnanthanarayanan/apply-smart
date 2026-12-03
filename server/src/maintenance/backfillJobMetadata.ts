import path from "node:path";
import dotenv from "dotenv";
import pg from "pg";
import type { JobBoard } from "../jobs/boards/shared/http.js";
import { jobMetadata, type JobMetadata } from "../jobs/metadata.js";
import { requireEnv } from "../shared/env.js";

// Fills jobs.work_mode, employment_type and posted_at from each job's raw_data with the module ingest uses, in batches.
// Only empty values are filled unless --force is given, so it can be run again at any time; remote is set to agree
// with any work mode it writes. With --dry-run nothing is written, and each board's counts are printed.
//   npm run backfill:metadata -- --dry-run
//   npm run backfill:metadata [-- --force]

dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env"), quiet: true });

const BATCH_SIZE = 500;
const COLUMNS = ["work_mode", "employment_type", "posted_at"] as const;
type Column = (typeof COLUMNS)[number];

export interface StoredJob {
  id: string;
  job_board: JobBoard;
  title: string;
  raw_data: unknown;
  last_updated: string;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string | null;
}

// The values the row ends up with, and which of them change.
export interface Plan {
  values: Record<Column, string | null>;
  changed: Column[];
}

export function planUpdate(job: StoredJob, force: boolean, now: number): Plan {
  const derived: JobMetadata = jobMetadata(job.job_board, job.raw_data, { title: job.title, lastUpdated: job.last_updated, now });
  const fresh: Record<Column, string | null> = {
    work_mode: derived.workMode,
    employment_type: derived.employmentType,
    posted_at: derived.postedAt,
  };
  const values = { ...fresh };
  const changed: Column[] = [];
  for (const column of COLUMNS) {
    const stored = column === "posted_at" ? isoText(job.posted_at) : job[column];
    if (stored !== null && !force) values[column] = stored;
    else if (fresh[column] !== stored) changed.push(column);
  }
  return { values, changed };
}

interface BoardCounts {
  scanned: number;
  set: Record<Column, number>; // rows that get a value they didn't have
  empty: Record<Column, number>; // rows left without one
}

export async function backfillJobMetadata(client: pg.Client, { dryRun, force }: { dryRun: boolean; force: boolean }) {
  const counts = new Map<string, BoardCounts>();
  const now = Date.now();
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { rows } = await client.query<StoredJob>(
      `select j.id, c.job_board, j.title, j.raw_data, j.last_updated, j.work_mode, j.employment_type, j.posted_at
       from jobs j join companies c on c.id = j.company_id
       where j.id > $1 and ($2 or j.work_mode is null or j.employment_type is null or j.posted_at is null)
       order by j.id
       limit $3`,
      [after, force, BATCH_SIZE],
    );
    if (rows.length === 0) break;
    after = rows.at(-1)!.id;

    const updates: { id: string; plan: Plan }[] = [];
    for (const row of rows) {
      // pg returns timestamptz as Date
      const job = { ...row, last_updated: isoText(row.last_updated)!, posted_at: isoText(row.posted_at) };
      const plan = planUpdate(job, force, now);
      const board = counts.get(job.job_board) ?? { scanned: 0, set: zero(), empty: zero() };
      board.scanned++;
      for (const column of COLUMNS) {
        if (plan.changed.includes(column) && plan.values[column] !== null) board.set[column]++;
        if (plan.values[column] === null) board.empty[column]++;
      }
      counts.set(job.job_board, board);
      if (plan.changed.length > 0) updates.push({ id: job.id, plan });
    }
    if (!dryRun && updates.length > 0) await saveBatch(client, updates);
  }
  return counts;
}

async function saveBatch(client: pg.Client, updates: { id: string; plan: Plan }[]): Promise<void> {
  await client.query(
    `update jobs j
     set work_mode = u.work_mode,
         employment_type = u.employment_type,
         posted_at = u.posted_at,
         remote = case when u.work_mode is null then j.remote else u.work_mode = 'remote' end
     from jsonb_to_recordset($1::jsonb) as u(id uuid, work_mode text, employment_type text, posted_at timestamptz)
     where j.id = u.id`,
    [JSON.stringify(updates.map(({ id, plan }) => ({ id, ...plan.values })))],
  );
}

function isoText(value: string | Date | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function zero(): Record<Column, number> {
  return { work_mode: 0, employment_type: 0, posted_at: 0 };
}

export function countsTable(counts: Map<string, BoardCounts>): string {
  const header = ["board", "scanned", "work_mode set", "still null", "employment_type set", "still null", "posted_at set", "still null"];
  const rows = [...counts]
    .sort(([a, x], [b, y]) => y.scanned - x.scanned || (a < b ? -1 : 1))
    .map(([board, c]) => [board, ...[c.scanned, ...COLUMNS.flatMap((col) => [c.set[col], c.empty[col]])].map(String)]);
  const total = [...counts.values()].reduce(
    (sum, c) => [sum[0]! + c.scanned, ...COLUMNS.flatMap((col, i) => [sum[1 + i * 2]! + c.set[col], sum[2 + i * 2]! + c.empty[col]])],
    [0, 0, 0, 0, 0, 0, 0],
  );
  const all = [header, ...rows, ["total", ...total.map(String)]];
  const widths = header.map((_, i) => Math.max(...all.map((row) => row[i]!.length)));
  const line = (row: string[]) =>
    `| ${row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join(" | ")} |`;
  return [
    line(header),
    `|${widths.map((w, i) => (i === 0 ? ":" : "-") + "-".repeat(w) + (i === 0 ? "-" : ":")).join("|")}|`,
    ...all.slice(1).map(line),
  ].join("\n");
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const unknown = [...args].filter((arg) => arg !== "--dry-run" && arg !== "--force");
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}. Use --dry-run and/or --force.`);
  const dryRun = args.has("--dry-run");
  const force = args.has("--force");
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const counts = await backfillJobMetadata(client, { dryRun, force });
    console.log(`${dryRun ? "Dry run: nothing written. " : ""}${force ? "Every value re-derived." : "Only empty values filled."}`);
    console.log(countsTable(counts));
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
