import { supabase } from "../../../database/client.js";
import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel } from "../shared/database.js";
import { keepOnlyIfBetter, learnWeights, limitEachMove, mistakeScore, placesInList } from "./learnWeights.js";
import { evidenceTotal, FEATURES, matchScore, MODEL, type Feature, type MatchFormula } from "./matchFormula.js";
import { modelInUse, type MatchModelRow } from "./modelInUse.js";
import { scoringArgs, scoringInputs } from "./scoreMatches.js";
import { loadFeatures, type ScoredJob } from "./shortlist.js";
import { lessonsByUser, type FeedbackRow, type Lesson } from "./userFeedback.js";

// Retrains the match model from what real users did, and saves the new weights as a new version in match_models.
//
// In: job_matches' feedback (what users applied to, took back, or kept scrolling past), and each of those users' open jobs
// with their signals, read exactly as a scoring run reads them. Nothing else: no hand-made labels.
// Out: either the model in use unchanged (modelInUse.ts: the newest saved version, or matchFormula.ts's MODEL), or a
// new version of it saved in match_models with what it was learned from. The worker runs this nightly before the job
// sync (worker/index.ts, recalibrate-matching); every user's next scoring run then uses the new weights.
// Where it fits: signals -> score -> Yours -> learning from users. This is the last step, closing the loop.
//
// The steps, each marked below:
//   1. enough new feedback?       300+ applies from 50+ users since the current weights were trained
//   2. turn behaviour into lessons GOOD / BAD per user, with the safety guards (userFeedback.ts)
//   3. split by time               learn from the oldest 80%, keep the newest 20% back for checking
//   4. learn                       new weights from the oldest 80% (learnWeights.ts)
//   5. limit each move             no weight moves more than 20%; sign-limited weights keep their sign
//   6. check and keep only if better  on the newest 20%, the new weights must make no more mistakes than the current
//   7. save                        the new version in match_models

// How much behaviour there must be before retraining runs: at least this many applies since the current weights were
// trained...
const MIN_ACTIONS = 300;
// ...from at least this many different users, so a handful of people can't steer everyone's matches.
const MIN_USERS = 50;
// The most lessons one user can give in a retrain: their most recent ones.
const MAX_LESSONS_PER_USER = 25;
// The share of lessons, the newest, kept back to check the new weights on (they never see these while learning).
const CHECK_SHARE = 0.2;

interface UserForLearning {
  userId: string;
  jobs: ScoredJob[];
  placeOfJob: Map<string, number>;
  lessons: Lesson[];
}

// A job's signals, in FEATURES' order, as the SQL works them out.
const signalsOf = (job: ScoredJob) => {
  const features: Record<Feature, number> = {
    roleMatch: job.role_match,
    titleMatch: job.title_match,
    resumeFitVsYourAverage: job.resume_fit_vs_your_average,
    notYourLevel: job.not_your_level ? 1 : 0,
  };
  return FEATURES.map((feature) => features[feature]);
};

// The average mistake score of these weights over the users with something to compare in the lessons the filter lets
// through (lower is better).
function averageMistakes(users: UserForLearning[], formula: MatchFormula, include: (lesson: Lesson) => boolean): number {
  const scores: number[] = [];
  for (const user of users) {
    const labelled = user.lessons.filter(include).map((lesson) => ({ id: lesson.jobId, label: lesson.label }));
    if (!labelled.some((job) => job.label === "GOOD") || labelled.every((job) => job.label === "GOOD")) continue;
    // Their Yours list as these weights would make it: every job's score, best first, cut to the size rule (every job
    // scoring the cutoff or more, and at least minYours).
    const scored = user.jobs.map((job) => {
      const signals = signalsOf(job);
      const features = Object.fromEntries(FEATURES.map((feature, j) => [feature, signals[j]!])) as Record<Feature, number>;
      const evidence = evidenceTotal(formula, features);
      return { id: job.job_id, evidence, score: matchScore(evidence) };
    });
    scored.sort((a, b) => b.score - a.score || b.evidence - a.evidence || (a.id < b.id ? 1 : -1));
    const overCutoff = scored.filter((job) => job.score >= formula.cutoff).length;
    const list = scored.slice(0, Math.max(formula.minYours, overCutoff));
    scores.push(mistakeScore(labelled, placesInList(list)));
  }
  return scores.length === 0 ? NaN : scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

// Runs steps 1 to 7 against the database DATABASE_URL names, measured against the model in use.
export async function retrainFromUsers(): Promise<{
  outcome: "not enough feedback" | "no usable lessons" | "kept the current weights" | "saved new weights";
  details: string[];
}> {
  const now = new Date();
  const current = await modelInUse();
  const inUse = current.formula;
  // 1. Every job_matches row with feedback, with when each account was made (for the new-account guard): applied is
  // outcome 1, anything else (only seen, or an apply taken back) 0.
  const { rows } = await query<FeedbackRow>(
    `select f.user_id, f.job_id, f.best_pos, f.seen_count,
            (f.applied_at is not null)::int as outcome,
            f.feedback_at as updated_at, u.created_at as account_created
     from job_matches f join auth.users u on u.id = f.user_id
     where f.feedback_at is not null`,
    [],
  );
  // Whether there's enough new behaviour to retrain on: applies since the current weights were trained, and how many
  // different users made them.
  const recent = rows.filter((row) => row.outcome !== 0 && row.updated_at.getTime() >= current.trainedAt.getTime());
  const recentUsers = new Set(recent.map((row) => row.user_id)).size;
  const trained = current.trainedAt.toISOString().slice(0, 10);
  const seen = `${recent.length} applies from ${recentUsers} users since version ${current.version} (${trained})`;
  if (recent.length < MIN_ACTIONS || recentUsers < MIN_USERS)
    return { outcome: "not enough feedback", details: [seen, `retraining needs ${MIN_ACTIONS} from ${MIN_USERS} users`] };

  // 2. Every user with lessons on jobs scoring can still use (open), with their open jobs' signals as their scoring run
  // reads them; a user without a confirmed profile has none.
  const users: UserForLearning[] = [];
  for (const [userId, lessons] of lessonsByUser(rows, now)) {
    const jobs = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)])
      .then(([loaded, parsed]) => {
        const inputs = scoringInputs(loaded, parsed, now);
        return inputs ? loadFeatures({ query: queryInParallel }, scoringArgs(userId, inputs, inUse)) : null;
      })
      .catch(() => null);
    if (!jobs) continue;
    // Their lessons on open jobs, at most their MAX_LESSONS_PER_USER most recent; none when what's left has no GOOD and
    // BAD to compare.
    const placeOfJob = new Map(jobs.map((job, i) => [job.job_id, i]));
    const usable = lessons
      .filter((lesson) => placeOfJob.has(lesson.jobId))
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, MAX_LESSONS_PER_USER);
    if (usable.some((lesson) => lesson.label === "GOOD") && usable.some((lesson) => lesson.label === "BAD"))
      users.push({ userId, jobs, placeOfJob, lessons: usable });
  }
  // 3. Every lesson split by time: the oldest 80% to learn from, the newest 20% to check the result on.
  const oldestFirst = users.flatMap((user) => user.lessons).sort((a, b) => a.at.getTime() - b.at.getTime() || (a.jobId < b.jobId ? -1 : 1));
  const cut = Math.round(oldestFirst.length * (1 - CHECK_SHARE));
  const [learnFrom, checkOn] = [oldestFirst.slice(0, cut), oldestFirst.slice(cut)];
  if (learnFrom.length === 0 || checkOn.length === 0) return { outcome: "no usable lessons", details: [seen] };
  const key = (lesson: Lesson) => `${lesson.userId}|${lesson.jobId}`;
  const forLearning = new Set(learnFrom.map(key));
  const isForLearning = (lesson: Lesson) => forLearning.has(key(lesson));
  const isForChecking = (lesson: Lesson) => !forLearning.has(key(lesson));

  // Each user as learning sees them: every open job's signals, and only the lessons to learn from.
  const learned = learnWeights(
    users.map((user) => ({
      signals: user.jobs.map(signalsOf),
      labelled: user.lessons
        .filter(isForLearning)
        .map((lesson) => ({ job: user.placeOfJob.get(lesson.jobId)!, label: lesson.label, weight: lesson.weight })),
    })),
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

  // A version already saved with this number is an error, so two runs can't both save it.
  const model: MatchModelRow = {
    version: current.version + 1,
    trained_at: now.toISOString(),
    starting_point: limited.startingPoint,
    weights: limited.weights,
  };
  const { error } = await supabase.from("match_models").insert(model);
  if (error) throw new Error(`Could not save match model version ${model.version}: ${error.message}`);
  return { outcome: "saved new weights", details: [...details, `saved as version ${current.version + 1}`] };
}
