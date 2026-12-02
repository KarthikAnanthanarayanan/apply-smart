import { z } from "zod";
import { loadMatchRows, type MatchRow } from "../../../database/queries/matches.js";
import { validationMessage } from "../shared/errors.js";
import { jobLocation } from "../jobs/location/jobLocation.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const MATCH_STATUSES = ["new", "saved", "applied", "dismissed"] as const; // new: no status yet

const MatchQuerySchema = z.object({
  status: z.enum(MATCH_STATUSES, { message: `status must be one of ${MATCH_STATUSES.join(", ")}.` }).optional(),
  limit: z.coerce
    .number({ message: "limit must be a number." })
    .int({ message: "limit must be a whole number." })
    .min(1, { message: "limit must be at least 1." })
    .max(MAX_LIMIT, { message: `limit must be at most ${MAX_LIMIT}.` })
    .default(DEFAULT_LIMIT),
  cursor: z.string().optional(),
});

// Where the next page starts: the last row of this one.
// Bounded like job_matches' columns, so a forged cursor is refused here rather than failing in Postgres.
const CursorSchema = z.tuple([
  z.number().int().min(0).max(100),
  z.iso.datetime({ offset: true }).refine((at) => !at.startsWith("0000") && !/[+-](1[6-9]|[2-9]\d):?\d\d$/.test(at)),
  z.uuid(),
]);
type Cursor = z.infer<typeof CursorSchema>;

interface Match {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  location: string | null; // what the card shows; null shows nothing
  applyUrl: string | null;
  lastUpdated: string;
  matchScore: number;
  reasons: string[];
  checks: string[];
  status: string | null;
  scoredAt: string;
}

export type MatchPage =
  | { ok: true; matches: Match[]; nextCursor: string | null }
  | { ok: false; reason: string };

export type LoadMatchRows = (args: {
  userId: string;
  status: string | null;
  limit: number;
  after: Cursor | null;
}) => Promise<MatchRow[]>;

// One page of the user's matches with their jobs, best score first, then newest. query is the request's query string:
// status, limit (default 50, at most 100) and cursor (nextCursor from the page before).
export async function listMatches(
  userId: string,
  query: unknown,
  load: LoadMatchRows = loadMatchRows,
): Promise<MatchPage> {
  const parsed = MatchQuerySchema.safeParse(query);
  if (!parsed.success)
    return { ok: false, reason: validationMessage(parsed.error) };
  const { status, limit, cursor } = parsed.data;

  let after: Cursor | null = null;
  if (cursor !== undefined) {
    after = decodeCursor(cursor);
    if (!after) return { ok: false, reason: "cursor isn't valid." };
  }

  // One more than the page, to know whether another page follows.
  const rows = await load({ userId, status: status ?? null, limit: limit + 1, after });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    ok: true,
    matches: page.map(toMatch),
    nextCursor: rows.length > limit && last ? encodeCursor([last.match_score, last.scored_at, last.job_id]) : null,
  };
}

function toMatch(row: MatchRow): Match {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    remote: row.remote,
    location: jobLocation(row.city, row.state, row.remote),
    applyUrl: row.apply_url,
    lastUpdated: row.last_updated,
    matchScore: row.match_score,
    reasons: row.reasons,
    checks: row.checks,
    status: row.status,
    scoredAt: row.scored_at,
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
