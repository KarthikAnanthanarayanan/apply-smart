import { saveMatchModel } from "../../../database/queries/matchModels.js";
import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel } from "../shared/database.js";
import { keepOnlyIfBetter, learnWeights, limitEachMove, mistakeScore, placesInList, yoursList, type Person } from "./learnWeights.js";
import { FEATURES, MAX_SCORE, MODEL, type MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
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

// Retrains the match model from what real users did, and saves the new weights as a new version in match_models.
//
// In: job_matches' feedback (what users applied to, took back, or kept scrolling past), and each of those users' open jobs
// with their signals, read exactly as a scoring run reads them. Nothing else: no hand-made labels.
// Out: either the model in use unchanged (modelInUse.ts: the newest saved version, or matchFormula.ts's MODEL), or a
// new version of it saved in match_models with what it was learned from. The worker runs this nightly before the job
// sync (worker/index.ts, recalibrate-matching); every user's next scoring run then uses the new weights.
// Where it fits: signals -> score -> Yours -> learning from users. This is the last step, closing the loop.
//
// The steps, each a function below:
//   1. enough new feedback?       300+ applies and take-backs from 50+ users since the current weights were trained
//   2. turn behaviour into lessons GOOD / BAD per user, with the safety guards (userFeedback.ts)
//   3. split by time               learn from the oldest 80%, keep the newest 20% back for checking
//   4. learn                       new weights from the oldest 80% (learnWeights.ts)
//   5. limit each move             no weight moves more than 20%; sign-limited weights keep their sign
//   6. check and keep only if better  on the newest 20%, the new weights must make no more mistakes than the current
//   7. save                        the new version in match_models

export interface RetrainResult {
  outcome: "not enough feedback" | "no usable lessons" | "kept the current weights" | "saved new weights";
  details: string[];
}

// 1. Every job_matches row with feedback, with when each account was made (for the new-account guard): applied is
// outcome 1, taken back -1, only seen 0.
async function loadFeedback(): Promise<FeedbackRow[]> {
  const { rows } = await query<FeedbackRow>(
    `select f.user_id, f.job_id, f.best_pos, f.seen_count,
            case when f.applied_at is not null then 1 when f.taken_back then -1 else 0 end as outcome,
            f.feedback_at as updated_at, u.created_at as account_created
     from job_matches f join auth.users u on u.id = f.user_id
     where f.feedback_at is not null`,
    [],
  );
  return rows;
}

// One user's open jobs with their signals, as their scoring run reads them; null without a confirmed profile.
async function loadUsersJobs(userId: string, formula: MatchFormula, now: Date): Promise<ScoredJob[] | null> {
  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const inputs = scoringInputs(loaded, parsed, now);
  if (!inputs) return null;
  return loadFeatures({ query: queryInParallel }, scoringArgs(userId, inputs, formula, now));
}

interface UserForLearning {
  userId: string;
  jobs: ScoredJob[];
  placeOfJob: Map<string, number>;
  lessons: Lesson[];
}

// 2. Every user with lessons on jobs scoring can still use: open, and not held down by a requirement they lack (a
// capped job's score says nothing about the weights).
async function usersWithLessons(rows: FeedbackRow[], formula: MatchFormula, now: Date): Promise<UserForLearning[]> {
  const users: UserForLearning[] = [];
  for (const [userId, lessons] of lessonsByUser(rows, now)) {
    const jobs = await loadUsersJobs(userId, formula, now).catch(() => null);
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

// Runs steps 1 to 7 against the database DATABASE_URL names, measured against the model in use.
export async function retrainFromUsers(now = new Date()): Promise<RetrainResult> {
  const current = await modelInUse();
  const inUse = current.formula;
  const rows = await loadFeedback();
  const recent = enoughNewFeedback(rows, current.trainedAt);
  const trained = current.trainedAt.toISOString().slice(0, 10);
  const seen = `${recent.actions} applies and take-backs from ${recent.users} users since version ${current.version} (${trained})`;
  if (!recent.enough) return { outcome: "not enough feedback", details: [seen, `retraining needs ${MIN_ACTIONS} from ${MIN_USERS} users`] };

  const users = await usersWithLessons(rows, inUse, now);
  const { learnFrom, checkOn } = splitOldestAndNewest(users.flatMap((user) => user.lessons));
  if (learnFrom.length === 0 || checkOn.length === 0) return { outcome: "no usable lessons", details: [seen] };
  const key = (lesson: Lesson) => `${lesson.userId}|${lesson.jobId}`;
  const forLearning = new Set(learnFrom.map(key));
  const isForLearning = (lesson: Lesson) => forLearning.has(key(lesson));
  const isForChecking = (lesson: Lesson) => !forLearning.has(key(lesson));

  const learned = learnWeights(
    users.map((user) => asPerson(user, isForLearning)),
    { ...MODEL.learnedWith, yoursSize: inUse.minYours },
  );
  const limited = limitEachMove({ ...inUse, ...learned }, inUse);

  const check = {
    name: "newest 20% of feedback",
    next: averageMistakes(users, limited, isForChecking),
    now: averageMistakes(users, inUse, isForChecking),
  };
  const decision = keepOnlyIfBetter([check]);
  const details = [
    seen,
    `${learnFrom.length} lessons from ${users.length} users to learn from, the newest ${checkOn.length} kept back`,
    `mistakes on the newest 20%: ${check.next.toFixed(4)} with the new weights, ${check.now.toFixed(4)} with version ${current.version}'s`,
  ];
  if (!decision.keep) return { outcome: "kept the current weights", details: [...details, ...decision.reasons] };

  await saveMatchModel({
    version: current.version + 1,
    trained_at: now.toISOString(),
    starting_point: limited.startingPoint,
    weights: limited.weights,
  });
  return { outcome: "saved new weights", details: [...details, `saved as version ${current.version + 1}`] };
}
