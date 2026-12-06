// What real users did with the jobs they were shown, turned into lessons the match model can learn from.
//
// In: job_matches' feedback rows (one per user and job: the best place it reached in their Yours list, how many sessions
// they saw it in near the top, and whether they applied and kept it, or took it back), with when each account was made.
// Out: for each user, a list of labelled jobs: GOOD (they want jobs like this) or BAD (they don't), each with a weight
// saying how much it should count.
// Where it fits: signals -> score -> Yours -> learning from users. This file is the first step of learning: it decides
// what each user's behaviour means, and whether there is enough of it to learn from at all (retrainFromUsers.ts runs
// the rest).

// How much behaviour there must be before retraining runs: at least this many applies and take-backs since the
// current weights were trained...
export const MIN_ACTIONS = 300;
// ...from at least this many different users, so a handful of people can't steer everyone's matches.
export const MIN_USERS = 50;
// The most lessons one user can give in a retrain: their most recent ones.
export const MAX_LESSONS_PER_USER = 25;
// Feedback from an account younger than this is ignored: a throwaway account can't push the weights around.
const MIN_ACCOUNT_AGE_MS = 24 * 60 * 60_000;
// More applies than BURST_APPLIES within BURST_MS is clicking, not choosing: those applies are ignored.
const BURST_APPLIES = 3;
const BURST_MS = 60_000;
// A job seen near the top in this many sessions or more, and never applied to, is a mild "no"...
const SEEN_WITHOUT_APPLYING_SESSIONS = 2;
// ...when "near the top" means within the first this-many places of Yours...
const SEEN_NEAR_TOP_PLACES = 20;
// ...and it counts a quarter as much as a real "no" (taking an apply back).
const SEEN_WITHOUT_APPLYING_WEIGHT = 0.25;
// An apply found further down the list counts more (see weightByPlace), up to this many times as much.
const MOST_AN_APPLY_COUNTS = 3;

export interface FeedbackRow {
  user_id: string;
  job_id: string;
  best_pos: number | null; // the best place the job reached in their Yours list (1 is the top); null outside Yours
  seen_count: number; // sessions it was seen in, in the top 20 of Yours
  outcome: number; // 1 applied and kept, -1 taken back (Undo or Move back), 0 only seen
  updated_at: Date;
  account_created: Date;
}

export interface Lesson {
  userId: string;
  jobId: string;
  label: "GOOD" | "BAD";
  weight: number; // how much this lesson counts: 2 counts as much as two lessons of 1
  at: Date; // when it happened: the newest lessons are kept back to check the new weights on
}

// How much an apply counts, by how far down the list the user went to find it. Jobs at the very top get applied to
// partly just for being at the top, so an apply from the top counts least: an apply at place 1 counts 1 (log2 of 2),
// at place 3 counts 2 (log2 of 4), and from place 7 on (or from outside Yours) counts the most, 3.
export function weightByPlace(bestPlace: number | null): number {
  if (bestPlace === null) return MOST_AN_APPLY_COUNTS;
  return Math.min(MOST_AN_APPLY_COUNTS, Math.log2(bestPlace + 1));
}

// One feedback row as a lesson, or null when it teaches nothing:
//   applied and kept -> GOOD, weighted by its place;
//   taken back (Undo or Move back) -> BAD, weight 1;
//   seen in two sessions or more in the top 20 and never applied to -> BAD, weight 0.25;
//   anything else (seen once, or only further down) -> nothing.
export function lessonFromRow(row: FeedbackRow): Lesson | null {
  const lesson = { userId: row.user_id, jobId: row.job_id, at: row.updated_at };
  if (row.outcome === 1) return { ...lesson, label: "GOOD", weight: weightByPlace(row.best_pos) };
  if (row.outcome === -1) return { ...lesson, label: "BAD", weight: 1 };
  const seenOftenNearTop =
    row.seen_count >= SEEN_WITHOUT_APPLYING_SESSIONS && row.best_pos !== null && row.best_pos <= SEEN_NEAR_TOP_PLACES;
  if (row.outcome === 0 && seenOftenNearTop) return { ...lesson, label: "BAD", weight: SEEN_WITHOUT_APPLYING_WEIGHT };
  return null;
}

// The jobs one user applied to in a burst: more than BURST_APPLIES applies within BURST_MS of each other.
export function appliesInABurst(rows: FeedbackRow[]): Set<string> {
  const applies = rows.filter((row) => row.outcome === 1).sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());
  const inBurst = new Set<string>();
  let windowStart = 0;
  for (let windowEnd = 0; windowEnd < applies.length; windowEnd++) {
    const endTime = applies[windowEnd]!.updated_at.getTime();
    while (endTime - applies[windowStart]!.updated_at.getTime() > BURST_MS) windowStart++;
    const appliesInWindow = windowEnd - windowStart + 1;
    if (appliesInWindow > BURST_APPLIES) {
      for (let i = windowStart; i <= windowEnd; i++) inBurst.add(applies[i]!.job_id);
    }
  }
  return inBurst;
}

// Each user's lessons, after the safety guards: accounts under a day old are skipped, and applies made in a burst are
// dropped. A user is kept only with at least one GOOD and one BAD lesson, since learning compares the two.
export function lessonsByUser(rows: FeedbackRow[], now: Date): Map<string, Lesson[]> {
  const rowsByUser = new Map<string, FeedbackRow[]>();
  for (const row of rows) rowsByUser.set(row.user_id, [...(rowsByUser.get(row.user_id) ?? []), row]);
  const result = new Map<string, Lesson[]>();
  for (const [userId, theirRows] of rowsByUser) {
    const accountAge = now.getTime() - theirRows[0]!.account_created.getTime();
    if (accountAge < MIN_ACCOUNT_AGE_MS) continue;
    const burst = appliesInABurst(theirRows);
    const lessons: Lesson[] = [];
    for (const row of theirRows) {
      if (row.outcome === 1 && burst.has(row.job_id)) continue;
      const lesson = lessonFromRow(row);
      if (lesson) lessons.push(lesson);
    }
    if (hasGoodAndBad(lessons)) result.set(userId, lessons);
  }
  return result;
}

function hasGoodAndBad(lessons: Lesson[]): boolean {
  return lessons.some((lesson) => lesson.label === "GOOD") && lessons.some((lesson) => lesson.label === "BAD");
}

// A user's lessons on jobs scoring can still use (open, and not held down by a requirement they lack), at most their
// MAX_LESSONS_PER_USER most recent; none when what's left has no GOOD and BAD to compare.
export function usableLessons(lessons: Lesson[], canUse: (jobId: string) => boolean): Lesson[] {
  const newestFirst = lessons.filter((lesson) => canUse(lesson.jobId)).sort((a, b) => b.at.getTime() - a.at.getTime());
  const kept = newestFirst.slice(0, MAX_LESSONS_PER_USER);
  return hasGoodAndBad(kept) ? kept : [];
}

// The share of lessons, the newest, kept back to check the new weights on (they never see these while learning).
export const CHECK_SHARE = 0.2;

// Every lesson split by time: the oldest 80% to learn from, the newest 20% to check the result on.
export function splitOldestAndNewest(lessons: Lesson[]): { learnFrom: Lesson[]; checkOn: Lesson[] } {
  const oldestFirst = [...lessons].sort((a, b) => a.at.getTime() - b.at.getTime() || (a.jobId < b.jobId ? -1 : 1));
  const cut = Math.round(oldestFirst.length * (1 - CHECK_SHARE));
  return { learnFrom: oldestFirst.slice(0, cut), checkOn: oldestFirst.slice(cut) };
}

// Whether there's enough new behaviour to retrain on: applies and take-backs since the current weights were trained,
// and how many different users made them.
export function enoughNewFeedback(rows: FeedbackRow[], since: Date): { actions: number; users: number; enough: boolean } {
  const recent = rows.filter((row) => row.outcome !== 0 && row.updated_at.getTime() >= since.getTime());
  const users = new Set(recent.map((row) => row.user_id)).size;
  return { actions: recent.length, users, enough: recent.length >= MIN_ACTIONS && users >= MIN_USERS };
}
