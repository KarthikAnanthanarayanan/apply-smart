import { z } from "zod";
import {
  countMatchViews,
  loadMatchCards,
  loadMatchRows,
  type MatchCursor,
  type MatchRow,
  type MatchView,
} from "../../../database/queries/matches.js";
import { validationMessage } from "../shared/errors.js";
import { cardDetails } from "../jobs/jobCard.js";
import { readJobFilters } from "../jobs/search/filters.js";
import { loadListedJobIds, type JobFilterArgs } from "../../../database/queries/feed.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const MatchQuerySchema = z.object({
  limit: z.coerce
    .number({ message: "limit must be a number." })
    .int({ message: "limit must be a whole number." })
    .min(1, { message: "limit must be at least 1." })
    .max(MAX_LIMIT, { message: `limit must be at most ${MAX_LIMIT}.` })
    .default(DEFAULT_LIMIT),
  cursor: z.string().optional(),
  view: z.enum(["open", "yours", "applied"], { message: 'view must be "open", "yours" or "applied".' }).default("open"),
});

// Where the next page starts: the last row of this one.
// Bounded like job_matches' columns, so a forged cursor is refused here rather than failing in Postgres.
const Timestamp = z.iso.datetime({ offset: true }).refine((at) => !at.startsWith("0000") && !/[+-](1[6-9]|[2-9]\d):?\d\d$/.test(at));
const OpenCursorSchema = z.tuple([z.number().int().min(0).max(100), Timestamp, z.uuid()]);
const AppliedCursorSchema = z.tuple([z.literal("applied"), Timestamp, z.uuid()]);

export interface Match {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null; // what the card shows; null shows nothing
  pay: string | null; // "$78k–$85k", "$40/hr"; null when the ad doesn't say
  logoUrl: string | null;
  applyUrl: string | null;
  matchScore: number | null; // null for a More roles job applied to before it was scored
  appliedAt: string | null;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean; // one of the 20 open jobs posted most recently
  listing: boolean; // Apply opens the role's listing on a job site, not the employer's own page
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export type MatchPage = { ok: true; matches: Match[]; nextCursor: string | null; counts: MatchCounts } | { ok: false; reason: string };

export type LoadMatchRows = (args: {
  userId: string;
  view: MatchView;
  limit: number;
  after: MatchCursor | null;
  filters?: JobFilterArgs;
}) => Promise<MatchRow[]>;

// One page of one view of the user's matches with their jobs, and how many matches each view holds. query is the
// request's query string: view ("open", the default, or "yours": every match not applied to, best score first; or
// "applied": most recently applied first), limit (default 50, at most 100) and cursor (nextCursor from the page before,
// in the same view).
export async function listMatches(
  userId: string,
  query: unknown,
  load: LoadMatchRows = loadMatchRows,
  filterQuery: Record<string, string[] | undefined> = {},
  countViews: (userId: string, filters: Omit<JobFilterArgs, "p_words">) => Promise<MatchCounts> = countMatchViews,
  loadListed: (jobIds: string[]) => Promise<Set<string>> = loadListedJobIds,
): Promise<MatchPage> {
  const parsed = MatchQuerySchema.safeParse(query);
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const { limit, cursor, view } = parsed.data;
  const filters = readJobFilters(filterQuery);
  if (!filters.ok) return filters;

  let after: MatchCursor | null = null;
  if (cursor !== undefined) {
    after = decodeCursor(cursor, view);
    if (!after) return { ok: false, reason: "cursor isn't valid." };
  }

  // One more than the page, to know whether another page follows. The counts take the filters but not the words, so the
  // tabs' counts hold still while the user types.
  const { p_words: _words, ...counted } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view, limit: limit + 1, after, filters: filters.args }),
    countViews(userId, counted),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const listed = await loadListed(page.map((row) => row.job_id));
  return {
    ok: true,
    matches: page.map((row) => toMatch(row, listed.has(row.job_id))),
    nextCursor: rows.length > limit && last ? encodeCursor(view, last) : null,
    counts,
  };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(
  userId: string,
  jobIds: string[],
  load: (userId: string, jobIds: string[]) => Promise<MatchRow[]> = loadMatchCards,
  loadListed: (jobIds: string[]) => Promise<Set<string>> = loadListedJobIds,
): Promise<Match[]> {
  const rows = await load(userId, jobIds);
  const listed = await loadListed(rows.map((row) => row.job_id));
  return rows.map((row) => toMatch(row, listed.has(row.job_id)));
}

function toMatch(row: MatchRow, listing: boolean): Match {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    ...cardDetails(row),
    applyUrl: row.apply_url,
    matchScore: row.match_score,
    appliedAt: row.applied_at,
    workMode: row.work_mode,
    employmentType: row.employment_type,
    postedAt: row.posted_at,
    isFresh: row.is_fresh,
    listing,
  };
}

function encodeCursor(view: MatchView, last: MatchRow): string {
  const cursor = view === "applied" ? ["applied", last.applied_at, last.job_id] : [last.match_score, last.scored_at, last.job_id];
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(cursor: string, view: MatchView): MatchCursor | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    return null;
  }
  if (view === "applied") {
    const parsed = AppliedCursorSchema.safeParse(value);
    return parsed.success ? { appliedAt: parsed.data[1], jobId: parsed.data[2] } : null;
  }
  const parsed = OpenCursorSchema.safeParse(value);
  return parsed.success ? { score: parsed.data[0], scoredAt: parsed.data[1], jobId: parsed.data[2] } : null;
}
