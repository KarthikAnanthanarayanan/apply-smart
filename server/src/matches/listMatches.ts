import { z } from "zod";
import { supabase } from "../../../database/queries/client.js";
import { validationMessage } from "../errors.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export const MATCH_STATUSES = ["new", "saved", "applied", "dismissed"] as const; // new: no status yet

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
const CursorSchema = z.tuple([z.number().int(), z.string().min(1), z.uuid()]);
type Cursor = z.infer<typeof CursorSchema>;

export interface Match {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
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

interface MatchRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  apply_url: string | null;
  last_updated: string;
  match_score: number;
  reasons: string[];
  checks: string[];
  status: string | null;
  scored_at: string;
}

export type LoadMatchRows = (args: {
  userId: string;
  status: string | null;
  limit: number;
  after: Cursor | null;
}) => Promise<MatchRow[]>;

const loadFromDatabase: LoadMatchRows = async ({ userId, status, limit, after }) => {
  const { data, error } = await supabase.rpc("list_matches", {
    p_user_id: userId,
    p_status: status,
    p_limit: limit,
    p_after_score: after?.[0] ?? null,
    p_after_scored_at: after?.[1] ?? null,
    p_after_job_id: after?.[2] ?? null,
  });
  if (error) throw new Error(`Could not load matches: ${error.message}`);
  return data as MatchRow[];
};

// One page of the user's matches with their jobs, best score first, then newest. query is the request's query string:
// status, limit (default 50, at most 100) and cursor (nextCursor from the page before).
export async function listMatches(
  userId: string,
  query: unknown,
  load: LoadMatchRows = loadFromDatabase,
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
    city: row.city,
    state: row.state,
    remote: row.remote,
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
    return parsed.success && !Number.isNaN(Date.parse(parsed.data[1])) ? parsed.data : null;
  } catch {
    return null;
  }
}
