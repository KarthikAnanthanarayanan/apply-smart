import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel } from "../shared/database.js";
import { keepOnlyIfBetter, learnWeights, limitEachMove, mistakeScore, placesInList, yoursList, type Person } from "./learnWeights.js";
import { FEATURES, MATCH_FORMULA, MAX_SCORE, MODEL, type MatchFormula, type Weights } from "./matchFormula.js";
import { scoringArgs, scoringInputs } from "./scoreMatches.js";
import { featuresOf, loadFeatures, type ScoredJob } from "./shortlist.js";
import {
  enoughNewFeedback,
  lessonsByUser,
  MIN_ACTIONS,
  MIN_USERS,
  splitOldestAndNewest,
  usableLessons,
  type FeedbackRow,
  type Lesson,
} from "./userFeedback.js";

// Retrains the match model from what real users did, and saves the new weights into matchFormula.ts.
//
// In: user_job_feedback (what users applied to, took back, or kept scrolling past), and each of those users' open jobs
// with their signals, read exactly as a scoring run reads them. Nothing else: no hand-made labels.
// Out: either the weights in matchFormula.ts unchanged, or a new version of them written into its MODEL block (between
// "MODEL START" and "MODEL END"), with its version, date and results. A weekly GitHub Action (.github/workflows/
// retrain.yml) runs this and commits the file when it changed; every user's next scoring run then uses the new weights.
// Where it fits: signals -> score -> Yours -> learning from users. This is the last step, closing the loop.
//
// The steps, each a function below:
//   1. enough new feedback?       300+ applies and take-backs from 50+ users since the current weights were trained
//   2. turn behaviour into lessons GOOD / BAD per user, with the safety guards (userFeedback.ts)
//   3. split by time               learn from the oldest 80%, keep the newest 20% back for checking
//   4. learn                       new weights from the oldest 80% (learnWeights.ts)
//   5. limit each move             no weight moves more than 20%; sign-limited weights keep their sign
//   6. check and keep only if better  on the newest 20%, the new weights must make no more mistakes than the current
//   7. save                        write the new MODEL block into matchFormula.ts

const MATCH_FORMULA_FILE = path.resolve(import.meta.dirname, "matchFormula.ts");

export interface RetrainResult {
  outcome: "not enough feedback" | "no usable lessons" | "kept the current weights" | "saved new weights";
  details: string[];
}

// 1. Everything in user_job_feedback, with when each account was made (for the new-account guard).
async function loadFeedback(): Promise<FeedbackRow[]> {
  const { rows } = await query<FeedbackRow>(
    `select f.user_id, f.job_id, f.best_pos, f.seen_count, f.outcome, f.updated_at, u.created_at as account_created
     from user_job_feedback f join auth.users u on u.id = f.user_id`,
    [],
  );
  return rows;
}

// One user's open jobs with their signals, as their scoring run reads them; null without a confirmed profile.
async function loadUsersJobs(userId: string, now: Date): Promise<ScoredJob[] | null> {
  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const inputs = scoringInputs(loaded, parsed, now);
  if (!inputs) return null;
  return loadFeatures({ query: queryInParallel }, scoringArgs(userId, inputs, MATCH_FORMULA, now));
}

interface UserForLearning {
  userId: string;
  jobs: ScoredJob[];
  placeOfJob: Map<string, number>;
  lessons: Lesson[];
}

// 2. Every user with lessons on jobs scoring can still use: open, and not held down by a requirement they lack (a
// capped job's score says nothing about the weights).
async function usersWithLessons(rows: FeedbackRow[], now: Date): Promise<UserForLearning[]> {
  const users: UserForLearning[] = [];
  for (const [userId, lessons] of lessonsByUser(rows, now)) {
    const jobs = await loadUsersJobs(userId, now).catch(() => null);
    if (!jobs) continue;
    const placeOfJob = new Map(jobs.map((job, i) => [job.job_id, i]));
    const canUse = (jobId: string) => {
      const place = placeOfJob.get(jobId);
      return place !== undefined && jobs[place]!.cap >= MAX_SCORE;
    };
    const usable = usableLessons(lessons, canUse);
    if (usable.length > 0) users.push({ userId, jobs, placeOfJob, lessons: usable });
  }
  return users;
}

const signalsOf = (job: ScoredJob) => {
  const features = featuresOf(job);
  return FEATURES.map((feature) => features[feature]);
};

// A user as learning sees them: every open job's signals, and only the lessons the filter lets through.
function asPerson(user: UserForLearning, include: (lesson: Lesson) => boolean): Person {
  return {
    signals: user.jobs.map(signalsOf),
    labelled: user.lessons
      .filter(include)
      .map((lesson) => ({ job: user.placeOfJob.get(lesson.jobId)!, label: lesson.label, weight: lesson.weight })),
  };
}

// The average mistake score of these weights over the users with something to compare in the lessons the filter lets
// through (lower is better).
export function averageMistakes(users: UserForLearning[], formula: MatchFormula, include: (lesson: Lesson) => boolean): number {
  const scores: number[] = [];
  for (const user of users) {
    const labelled = user.lessons.filter(include).map((lesson) => ({ id: lesson.jobId, label: lesson.label }));
    const hasGood = labelled.some((job) => job.label === "GOOD");
    const hasOther = labelled.some((job) => job.label !== "GOOD");
    if (!hasGood || !hasOther) continue;
    const list = yoursList(
      user.jobs.map(signalsOf),
      user.jobs.map((job) => job.job_id),
      user.jobs.map((job) => job.cap),
      formula,
    );
    scores.push(mistakeScore(labelled, placesInList(list)));
  }
  return scores.length === 0 ? NaN : scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

// Runs steps 1 to 7 against the database DATABASE_URL names.
export async function retrainFromUsers(now = new Date()): Promise<RetrainResult> {
  const rows = await loadFeedback();
  const since = new Date(`${MODEL.trained}T00:00:00Z`);
  const recent = enoughNewFeedback(rows, since);
  const seen = `${recent.actions} applies and take-backs from ${recent.users} users since version ${MODEL.version} (${MODEL.trained})`;
  if (!recent.enough) return { outcome: "not enough feedback", details: [seen, `retraining needs ${MIN_ACTIONS} from ${MIN_USERS} users`] };

  const users = await usersWithLessons(rows, now);
  const { learnFrom, checkOn } = splitOldestAndNewest(users.flatMap((user) => user.lessons));
  if (learnFrom.length === 0 || checkOn.length === 0) return { outcome: "no usable lessons", details: [seen] };
  const key = (lesson: Lesson) => `${lesson.userId}|${lesson.jobId}`;
  const forLearning = new Set(learnFrom.map(key));
  const isForLearning = (lesson: Lesson) => forLearning.has(key(lesson));
  const isForChecking = (lesson: Lesson) => !forLearning.has(key(lesson));

  const learned = learnWeights(
    users.map((user) => asPerson(user, isForLearning)),
    { ...MODEL.learnedWith, yoursSize: MATCH_FORMULA.minYours },
  );
  const limited = limitEachMove({ ...MATCH_FORMULA, ...learned }, MATCH_FORMULA);

  const check = {
    name: "newest 20% of feedback",
    next: averageMistakes(users, limited, isForChecking),
    now: averageMistakes(users, MATCH_FORMULA, isForChecking),
  };
  const decision = keepOnlyIfBetter([check]);
  const details = [
    seen,
    `${learnFrom.length} lessons from ${users.length} users to learn from, the newest ${checkOn.length} kept back`,
    `mistakes on the newest 20%: ${check.next.toFixed(4)} with the new weights, ${check.now.toFixed(4)} with version ${MODEL.version}'s`,
  ];
  if (!decision.keep) return { outcome: "kept the current weights", details: [...details, ...decision.reasons] };

  const about =
    `retrained from ${learnFrom.length} lessons from ${users.length} real users (${recent.actions} applies and take-backs since ` +
    `version ${MODEL.version}), each number within 20% of version ${MODEL.version}'s; mistakes on the newest 20% of ` +
    `feedback ${check.next.toFixed(4)} against ${check.now.toFixed(4)}.`;
  saveModel(
    {
      version: MODEL.version + 1,
      trained: now.toISOString().slice(0, 10),
      startingPoint: limited.startingPoint,
      weights: limited.weights,
      learnedWith: MODEL.learnedWith,
    },
    about,
  );
  return { outcome: "saved new weights", details };
}

export interface SavedModel {
  version: number;
  trained: string; // YYYY-MM-DD
  startingPoint: number;
  weights: Weights;
  learnedWith: { weightRestraint: number; sharpness: number };
}

// The MODEL block as matchFormula.ts holds it: a comment saying where the weights came from, then the numbers.
export function modelBlock(model: SavedModel, about: string): string {
  const comment = wrapComment(`Version ${model.version}, trained ${model.trained}: ${about}`);
  const round = (value: number) => Number(value.toFixed(4));
  const weights = FEATURES.map((feature) => `    ${feature}: ${round(model.weights[feature])},`).join("\n");
  return `// MODEL START
${comment}
export const MODEL = {
  version: ${model.version},
  trained: "${model.trained}",
  startingPoint: ${round(model.startingPoint)},
  weights: {
${weights}
  } satisfies Weights,
  learnedWith: { weightRestraint: ${model.learnedWith.weightRestraint}, sharpness: ${model.learnedWith.sharpness} },
};
// MODEL END`;
}

// Text as // comment lines of at most 120 characters.
function wrapComment(text: string): string {
  const lines: string[] = [];
  let line = "//";
  for (const word of text.split(/\s+/)) {
    if (line.length + 1 + word.length > 120) {
      lines.push(line);
      line = "//";
    }
    line += ` ${word}`;
  }
  lines.push(line);
  return lines.join("\n");
}

// 7. Replaces the MODEL block in matchFormula.ts (file: for tests) and leaves the rest of the file as it is.
export function saveModel(model: SavedModel, about: string, file = MATCH_FORMULA_FILE): void {
  const source = readFileSync(file, "utf8");
  const start = source.indexOf("// MODEL START");
  const end = source.indexOf("// MODEL END");
  if (start === -1 || end === -1) throw new Error(`${file} has no MODEL START / MODEL END block`);
  writeFileSync(file, source.slice(0, start) + modelBlock(model, about) + source.slice(end + "// MODEL END".length));
}
