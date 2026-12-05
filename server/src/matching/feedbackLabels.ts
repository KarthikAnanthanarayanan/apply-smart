import type { Weights } from "./matchFormula.js";

// Turns what real users did with jobs (user_job_feedback) into training labels for npm run calibrate -- --with-feedback,
// alongside the calibration labels, and decides whether the model fitted on both may replace the live one.

export const MIN_ACTIONS = 300; // applies and take-backs since the last retrain, before retraining runs at all
export const MIN_USERS = 50; // from at least this many users
export const MAX_LABELS_PER_USER = 25; // no one user's behaviour outweighs the rest
const MIN_ACCOUNT_AGE_MS = 24 * 60 * 60_000; // a newer account's feedback is ignored
const BURST_APPLIES = 3; // more applies than this within BURST_MS are a burst, and ignored
const BURST_MS = 60_000;
const SEEN_BAD_WEIGHT = 0.25; // seen twice near the top and never applied to: a weak no
const SEEN_BAD_MIN = 2;
const SEEN_BAD_TOP = 20;
const MAX_POSITION_WEIGHT = 3;
export const HOLDOUT_SHARE = 0.2; // the newest share of feedback labels, held out to judge the new model
export const MAX_MOVE = 0.2; // no weight moves further than this share of its live value

export interface FeedbackRow {
  user_id: string;
  job_id: string;
  best_pos: number | null;
  seen_count: number;
  outcome: number; // 1 applied and kept, -1 taken back, 0 seen only
  updated_at: Date;
  account_created: Date; // the user's account (auth.users.created_at)
}

export interface FeedbackLabel {
  userId: string;
  jobId: string;
  label: "GOOD" | "BAD";
  weight: number;
  at: Date;
}

// How much an apply counts by where the job was: one found further down counts more, since jobs at the top get
// applied to partly for being at the top. A job applied to from outside Yours (no place) counts the most.
export function positionWeight(bestPos: number | null): number {
  if (bestPos === null) return MAX_POSITION_WEIGHT;
  return Math.min(MAX_POSITION_WEIGHT, Math.log2(bestPos + 1));
}

// A row as a label: applied and kept is GOOD; taken back is BAD; seen in two sessions or more in the top 20 and never
// applied to is a weak BAD; anything else says nothing.
export function labelOf(row: FeedbackRow): FeedbackLabel | null {
  const base = { userId: row.user_id, jobId: row.job_id, at: row.updated_at };
  if (row.outcome === 1) return { ...base, label: "GOOD", weight: positionWeight(row.best_pos) };
  if (row.outcome === -1) return { ...base, label: "BAD", weight: 1 };
  if (row.outcome === 0 && row.seen_count >= SEEN_BAD_MIN && row.best_pos !== null && row.best_pos <= SEEN_BAD_TOP)
    return { ...base, label: "BAD", weight: SEEN_BAD_WEIGHT };
  return null;
}

// The ids of a user's applies that came in a burst: more than BURST_APPLIES within BURST_MS.
export function burstApplies(rows: FeedbackRow[]): Set<string> {
  const applies = rows.filter((row) => row.outcome === 1).sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());
  const burst = new Set<string>();
  let start = 0;
  for (let end = 0; end < applies.length; end++) {
    while (applies[end]!.updated_at.getTime() - applies[start]!.updated_at.getTime() > BURST_MS) start++;
    if (end - start + 1 > BURST_APPLIES) for (let i = start; i <= end; i++) burst.add(applies[i]!.job_id);
  }
  return burst;
}

// Each user's labels, after the spam guards: accounts under a day old are ignored, and so are applies in a burst.
// Only users with a GOOD and a BAD label are kept, since only they give pairs; the jobs scoring can't use are dropped
// later (usable), with the per-user cap.
export function userLabels(rows: FeedbackRow[], now: Date): Map<string, FeedbackLabel[]> {
  const byUser = new Map<string, FeedbackRow[]>();
  for (const row of rows) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
  const result = new Map<string, FeedbackLabel[]>();
  for (const [userId, mine] of byUser) {
    if (now.getTime() - mine[0]!.account_created.getTime() < MIN_ACCOUNT_AGE_MS) continue;
    const burst = burstApplies(mine);
    const labels = mine.flatMap((row) => (row.outcome === 1 && burst.has(row.job_id) ? [] : (labelOf(row) ?? [])));
    if (hasPairs(labels)) result.set(userId, labels);
  }
  return result;
}

const hasPairs = (labels: FeedbackLabel[]) => labels.some((l) => l.label === "GOOD") && labels.some((l) => l.label === "BAD");

// A user's labels on jobs scoring can use (open, with no hard requirement capping the score), their most recent
// MAX_LABELS_PER_USER, or none when they no longer give a pair.
export function usableLabels(labels: FeedbackLabel[], usable: (jobId: string) => boolean): FeedbackLabel[] {
  const kept = labels
    .filter((label) => usable(label.jobId))
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, MAX_LABELS_PER_USER);
  return hasPairs(kept) ? kept : [];
}

// Every user's labels split by time: the oldest (1 - HOLDOUT_SHARE) to train on, the newest to judge the new model.
export function splitByTime(labels: FeedbackLabel[]): { train: FeedbackLabel[]; holdout: FeedbackLabel[] } {
  const sorted = [...labels].sort((a, b) => a.at.getTime() - b.at.getTime() || (a.jobId < b.jobId ? -1 : 1));
  const cut = Math.round(sorted.length * (1 - HOLDOUT_SHARE));
  return { train: sorted.slice(0, cut), holdout: sorted.slice(cut) };
}

// Whether there's enough new behaviour to retrain on: applies and take-backs since the last retrain, and their users.
export function enoughData(rows: FeedbackRow[], since: Date): { actions: number; users: number; enough: boolean } {
  const recent = rows.filter((row) => row.outcome !== 0 && row.updated_at.getTime() >= since.getTime());
  const users = new Set(recent.map((row) => row.user_id)).size;
  return { actions: recent.length, users, enough: recent.length >= MIN_ACTIONS && users >= MIN_USERS };
}

interface Model {
  intercept: number;
  weights: Weights;
}

// The model with each number kept within MAX_MOVE of its live value.
export function clampToLive<T extends Model>(model: T, live: Model): T {
  const clamp = (value: number, around: number) => {
    const room = Math.abs(around) * MAX_MOVE;
    return Math.min(around + room, Math.max(around - room, value));
  };
  const weights = Object.fromEntries(
    Object.entries(model.weights).map(([feature, value]) => [feature, clamp(value, live.weights[feature as keyof Weights])]),
  ) as Weights;
  return { ...model, intercept: clamp(model.intercept, live.intercept), weights };
}

// The new model replaces the live one only when its pair loss is no worse on both holdouts. A holdout with no pairs
// can't judge it, so it doesn't pass.
export function passesGate(holdouts: { name: string; next: number; live: number }[]): { pass: boolean; reasons: string[] } {
  const reasons = holdouts.flatMap(({ name, next, live }) => {
    if (!Number.isFinite(next) || !Number.isFinite(live)) return [`${name}: no pairs to judge by`];
    return next > live ? [`${name}: loss ${next.toFixed(4)} is above the live model's ${live.toFixed(4)}`] : [];
  });
  return { pass: reasons.length === 0, reasons };
}
