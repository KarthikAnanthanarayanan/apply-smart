import { z } from "zod";
import { countFeed, loadFeedRows, loadListedJobIds, type FeedRow, type JobFilterArgs } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/errors.js";
import { jobLocation } from "../location/jobLocation.js";
import { readJobFilters } from "./filters.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const COUNT_CACHE_MS = 10 * 60_000;
const COUNT_CACHE_SIZE = 200;

const FeedQuerySchema = z.object({
  limit: z.coerce
    .number({ message: "limit must be a number." })
    .int({ message: "limit must be a whole number." })
    .min(1, { message: "limit must be at least 1." })
    .max(MAX_LIMIT, { message: `limit must be at most ${MAX_LIMIT}.` })
    .default(DEFAULT_LIMIT),
  cursor: z.string().optional(),
});

// The last row of a page: [posted_at, last_updated, job_id], newest first.
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }).nullable(), z.iso.datetime({ offset: true }), z.uuid()]);
type Cursor = z.infer<typeof CursorSchema>;

interface FeedJob {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null;
  applyUrl: string | null;
  lastUpdated: string;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean; // one of the 20 open jobs posted most recently
  listing: boolean; // Apply opens the role's listing on a job site, not the employer's own page
}

// total: null for a user's ungraded jobs, which aren't counted.
export type FeedPage = { ok: true; jobs: FeedJob[]; nextCursor: string | null; total: number | null } | { ok: false; reason: string };

export interface FeedDeps {
  load: (filters: JobFilterArgs, limit: number, after: Cursor | null, excludeUser?: string | null) => Promise<FeedRow[]>;
  count: (filters: JobFilterArgs) => Promise<number>;
  listed: (jobIds: string[]) => Promise<Set<string>>;
  now: () => number;
}

const feedDeps: FeedDeps = { load: loadFeedRows, count: countFeed, listed: loadListedJobIds, now: Date.now };

const counts = new Map<string, { at: number; total: number }>();

// excludeUser: list the jobs not graded for this user, their More roles, instead of every job.
export async function listFeed(
  query: Record<string, string[] | undefined>,
  deps: FeedDeps = feedDeps,
  excludeUser: string | null = null,
): Promise<FeedPage> {
  const parsed = FeedQuerySchema.safeParse({ limit: query.limit?.at(-1), cursor: query.cursor?.at(-1) });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const { limit, cursor } = parsed.data;

  let after: Cursor | null = null;
  if (cursor !== undefined) {
    after = decodeCursor(cursor);
    if (!after) return { ok: false, reason: "cursor isn't valid." };
  }

  const [rows, total] = await Promise.all([
    deps.load(filters.args, limit + 1, after, excludeUser),
    excludeUser ? null : cachedCount(filters.key, filters.args, deps),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const listed = await deps.listed(page.map((row) => row.job_id));
  return {
    ok: true,
    jobs: page.map((row) => toJob(row, listed.has(row.job_id))),
    nextCursor: rows.length > limit && last ? encodeCursor([last.posted_at, last.last_updated, last.job_id]) : null,
    total,
  };
}

export function clearFeedCounts(): void {
  counts.clear();
}

async function cachedCount(key: string, filters: JobFilterArgs, deps: FeedDeps): Promise<number> {
  const cached = counts.get(key);
  if (cached && deps.now() - cached.at < COUNT_CACHE_MS) return cached.total;
  const total = await deps.count(filters);
  counts.set(key, { at: deps.now(), total });
  if (counts.size > COUNT_CACHE_SIZE) counts.delete(counts.keys().next().value!);
  return total;
}

function toJob(row: FeedRow, listing: boolean): FeedJob {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    applyUrl: row.apply_url,
    lastUpdated: row.last_updated,
    workMode: row.work_mode,
    employmentType: row.employment_type,
    postedAt: row.posted_at,
    isFresh: row.is_fresh,
    listing,
  };
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(cursor: string): Cursor | null {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
