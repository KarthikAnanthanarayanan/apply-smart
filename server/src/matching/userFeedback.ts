import { DAY_MS } from "../shared/time.js";

// What real users did with the jobs they were shown, turned into lessons the match model can learn from.
//
// In: job_matches' feedback rows (one per user and job: the best place it reached in their Yours list, how many sessions
// they saw it in near the top, and whether they applied), with when each account was made.
// Out: for each user, a list of labelled jobs: GOOD (they want jobs like this) or BAD (they don't), each with a weight
// saying how much it should count.
// Where it fits: signals -> score -> Yours -> learning from users. This file is the first step of learning: it decides
// what each user's behaviour means (retrainFromUsers.ts decides whether there is enough of it, and runs the rest).

// Feedback from an account younger than this is ignored: a throwaway account can't push the weights around.
const MIN_ACCOUNT_AGE_MS = DAY_MS;
// More applies than BURST_APPLIES within BURST_MS is clicking, not choosing: those applies are ignored.
const BURST_APPLIES = 3;
const BURST_MS = 60_000;
// A job seen near the top in this many sessions or more, and never applied to, is a mild "no"...
const SEEN_WITHOUT_APPLYING_SESSIONS = 2;
// ...when "near the top" means within the first this-many places of Yours...
const SEEN_NEAR_TOP_PLACES = 20;
// ...and it counts a quarter as much as an apply at the top of the list.
const SEEN_WITHOUT_APPLYING_WEIGHT = 0.25;
// An apply found further down the list counts more (see lessonsByUser), up to this many times as much.
const MOST_AN_APPLY_COUNTS = 3;

export interface FeedbackRow {
  user_id: string;
  job_id: string;
  best_pos: number | null; // the best place the job reached in their Yours list (1 is the top); null outside Yours
  seen_count: number; // sessions it was seen in, in the top 20 of Yours
  outcome: number; // 1 applied (applied_at set), 0 not: only seen, or an apply taken back (Undo or Move back)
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

// The jobs one user applied to in a burst: more than BURST_APPLIES applies within BURST_MS of each other.
export function appliesInABurst(rows: FeedbackRow[]): Set<string> {
  const applies = rows.filter((row) => row.outcome === 1).sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());
  const inBurst = new Set<string>();
  let windowStart = 0;
  for (let windowEnd = 0; windowEnd < applies.length; windowEnd++) {
    const endTime = applies[windowEnd]!.updated_at.getTime();
    while (endTime - applies[windowStart]!.updated_at.getTime() > BURST_MS) windowStart++;
    if (windowEnd - windowStart + 1 > BURST_APPLIES) for (let i = windowStart; i <= windowEnd; i++) inBurst.add(applies[i]!.job_id);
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
    if (now.getTime() - theirRows[0]!.account_created.getTime() < MIN_ACCOUNT_AGE_MS) continue;
    const burst = appliesInABurst(theirRows);
    const lessons: Lesson[] = [];
    for (const row of theirRows) {
      if (row.outcome === 1 && burst.has(row.job_id)) continue;
      // Applied and kept: GOOD, weighted by how far down the list the user went to find it. Jobs at the very top get
      // applied to partly just for being at the top, so an apply from the top counts least: at place 1 it counts 1 (log2
      // of 2), at place 3 2 (log2 of 4), and from place 7 on (or from outside Yours) the most, 3. Seen in two sessions or
      // more in the top 20 and never applied to: BAD, weight 0.25. Anything else (seen once, or only further down)
      // teaches nothing.
      const lesson = { userId: row.user_id, jobId: row.job_id, at: row.updated_at };
      const place = row.best_pos;
      const applyWeight = place === null ? MOST_AN_APPLY_COUNTS : Math.min(MOST_AN_APPLY_COUNTS, Math.log2(place + 1));
      if (row.outcome === 1) lessons.push({ ...lesson, label: "GOOD", weight: applyWeight });
      else if (row.seen_count >= SEEN_WITHOUT_APPLYING_SESSIONS && place !== null && place <= SEEN_NEAR_TOP_PLACES)
        lessons.push({ ...lesson, label: "BAD", weight: SEEN_WITHOUT_APPLYING_WEIGHT });
    }
    if (lessons.some((lesson) => lesson.label === "GOOD") && lessons.some((lesson) => lesson.label === "BAD")) result.set(userId, lessons);
  }
  return result;
}
