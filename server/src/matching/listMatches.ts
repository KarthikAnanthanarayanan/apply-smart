import { z } from "zod";
import { countMatchViews, loadMatchRows, type MatchCursor, type MatchRow, type MatchView } from "../../../database/queries/matches.js";
import { validationMessage } from "../shared/errors.js";
import { jobLocation } from "../jobs/location/jobLocation.js";
import { readJobFilters } from "../jobs/search/filters.js";
import { loadListedJobIds, type JobFilterArgs } from "../../../database/queries/feed.js";
import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { readJobFacts } from "../jobs/ingest/jobFacts.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { blockers, candidateFacts, checkFacts, type CandidateFacts } from "./factChecks.js";
import { profileDetails, ScoringProfileSchema } from "./profileText.js";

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

interface Match {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null; // what the card shows; null shows nothing
  applyUrl: string | null;
  lastUpdated: string;
  matchScore: number;
  blockers: string[]; // hard requirements their profile doesn't show they meet, at most two (factChecks)
  scoredAt: string;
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
// in the same view). Each match's blockers compare its job's facts with the user's profile as it is now.
export async function listMatches(
  userId: string,
  query: unknown,
  load: LoadMatchRows = loadMatchRows,
  filterQuery: Record<string, string[] | undefined> = {},
  countViews: (userId: string) => Promise<MatchCounts> = countMatchViews,
  loadListed: (jobIds: string[]) => Promise<Set<string>> = loadListedJobIds,
  loadCandidate: (userId: string) => Promise<CandidateFacts | null> = loadCandidateFacts,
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

  // One more than the page, to know whether another page follows.
  const [rows, counts, candidate] = await Promise.all([
    load({ userId, view, limit: limit + 1, after, filters: filters.args }),
    countViews(userId),
    loadCandidate(userId),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const listed = await loadListed(page.map((row) => row.job_id));
  const now = new Date();
  return {
    ok: true,
    matches: page.map((row) =>
      toMatch(row, listed.has(row.job_id), candidate ? blockers(checkFacts(readJobFacts(row.facts), candidate, now)) : []),
    ),
    nextCursor: rows.length > limit && last ? encodeCursor(view, last) : null,
    counts,
  };
}

// What the user's profile shows, for their matches' blockers: null without a confirmed profile.
async function loadCandidateFacts(userId: string): Promise<CandidateFacts | null> {
  const [row, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const profile = ScoringProfileSchema.safeParse(row);
  return profile.success ? candidateFacts(profileDetails(profile.data, parsed)) : null;
}

function toMatch(row: MatchRow, listing: boolean, blockers: string[]): Match {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    applyUrl: row.apply_url,
    lastUpdated: row.last_updated,
    matchScore: row.match_score,
    blockers,
    scoredAt: row.scored_at,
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
