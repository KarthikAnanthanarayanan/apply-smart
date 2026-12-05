import { writeFileSync } from "node:fs";
import path from "node:path";
import { loadProfileForScoring } from "../../database/queries/profiles.js";
import {
  FEATURES,
  MATCH_FORMULA,
  matchScore,
  probability,
  weightsFile,
  type Feature,
  type MatchFormula,
} from "../src/matching/matchFormula.js";
import { fitPairOrder, type TrainingPerson } from "../src/matching/pairFit.js";
import { scoreMatches, scoringArgs, scoringInputs } from "../src/matching/scoreMatches.js";
import { MODEL } from "../src/matching/weights.js";
import { featuresOf, loadFeatures, type ScoredJob } from "../src/matching/shortlist.js";
import { loadLatestResumeProfile } from "../src/resumes/resumes.js";
import { queryInParallel } from "../src/shared/database.js";
import {
  BASELINE,
  CALIBRATION_PROFILES,
  categoryWeights,
  createUser,
  deleteUsers,
  generations,
  LABELS,
  pairs,
  positions,
  type LabelledJob,
} from "./calibration.js";

// Refits the match model (matchFormula.ts) on the calibration labels of the tune, validate and pool splits
// (labels.json) against the jobs open now, as pairFit.ts fits it: the weights that order each profile's GOOD jobs
// above its OKAY and BAD ones, Yours's cut-off included. Each training job weighs the share of its category in Yours
// over its share in training (categoryWeights), so the fit counts each kind of job as often as Yours shows it. The
// penalty and sharpness are picked by 5-fold cross-validation over those labels (folds by profile and label, seeded,
// three times over):
// each setting is fitted on four folds and judged on the fifth as Yours would order it, caps and all, and the live
// model is judged on the same held-out jobs. The best setting is then fitted on every training label. It's written to
// server/src/matching/weights.ts as the next version only when asked, and only when its cross-validated loss isn't
// above the live model's (which, when the live model was fitted on these labels, has seen them: retraining on the same
// labels keeps it); it ships as a code change, and each user's next scoring run uses it.
// TEST and FINAL are left for calibrate:check. Users' applies aren't used: they give no job a user wouldn't want, so
// they can't order anything. Throwaway users are made for the calibration profiles (embedding each profile, nothing
// generated) and deleted at the end; real users aren't read.
//   npm run matching:retrain [-- --save] [--force]
//   --save: write the new model to weights.ts; --force: even when its cross-validated loss is above the live one's
const args = process.argv.slice(2);
const SAVE = args.includes("--save");
const FORCE = args.includes("--force");
const TRAIN_SPLITS = new Set(["tune", "validate", "pool"]);
const SETTINGS = [0.003, 0.01, 0.03].flatMap((lambda) => [0.25, 0.5].map((tau) => ({ lambda, tau })));
const FOLDS = 5;
const SEEDS = [11, 12, 13]; // cross-validation is repeated with each seed's folds and averaged: one split's loss is noisy
const db = { query: queryInParallel };
const WEIGHTS_FILE = path.resolve(import.meta.dirname, "../src/matching/weights.ts");

// A user's open jobs with their features and the caps their facts set, as one scoring run sees them.
interface Person {
  key: string;
  jobs: ScoredJob[];
  index: Map<string, number>; // job id to its place in jobs
}

const vector = (job: ScoredJob) => {
  const features = featuresOf(job);
  return FEATURES.map((feature) => features[feature]);
};

// What a scoring run would ask the shortlist for, without embedding anything.
async function personOf(key: string, userId: string, formula: MatchFormula, now: Date): Promise<Person> {
  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const inputs = scoringInputs(loaded, parsed, now);
  if (!inputs) throw new Error(`${key} has no confirmed profile`);
  const jobs = await loadFeatures(db, scoringArgs(userId, inputs, formula, now));
  return { key, jobs, index: new Map(jobs.map((job, i) => [job.job_id, i])) };
}

// The person's Yours list as a run with this model would save it, in the order list_matches shows it: every job scoring
// the cutoff or more, topped up with the next best to minYours.
function yoursList(person: Person, formula: MatchFormula): { id: string; score: number }[] {
  const scored = person.jobs
    .map((job) => {
      const p = probability(formula, featuresOf(job));
      return { id: job.job_id, p, score: matchScore(p, job.cap) };
    })
    .sort((a, b) => b.score - a.score || b.p - a.p || (a.id < b.id ? 1 : -1));
  const over = scored.filter((job) => job.score >= formula.cutoff).length;
  return scored.slice(0, Math.max(formula.minYours, over)).map(({ id, score }) => ({ id, score }));
}

// The person's training labels on jobs open now.
const training = (person: Person): LabelledJob[] =>
  LABELS.profiles[person.key]!.jobs.filter((job) => TRAIN_SPLITS.has(job.split) && person.index.has(job.id));

const foldKey = (key: string, id: string) => `${key}|${id}`;

// Each training label's fold: each profile's GOOD, OKAY and BAD jobs shuffled (seeded) and dealt in turn.
function folds(people: Person[], seed: number): Map<string, number> {
  let state = seed;
  const random = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const result = new Map<string, number>();
  for (const person of people)
    for (const label of ["GOOD", "OKAY", "BAD"] as const) {
      const ids = training(person)
        .filter((job) => job.label === label)
        .map((job) => job.id)
        .sort();
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [ids[i], ids[j]] = [ids[j]!, ids[i]!];
      }
      ids.forEach((id, n) => result.set(foldKey(person.key, id), n % FOLDS));
    }
  return result;
}

// The model fitted on the training labels keep accepts.
function fit(
  people: Person[],
  keep: (key: string, job: LabelledJob) => boolean,
  setting: { lambda: number; tau: number },
  base: MatchFormula,
) {
  const kept = people.map((person) => training(person).filter((job) => keep(person.key, job)));
  const weightOf = categoryWeights(kept.flat());
  const trainingPeople: TrainingPerson[] = people.map((person, i) => ({
    features: person.jobs.map(vector),
    labelled: kept[i]!.map((job) => ({ job: person.index.get(job.id)!, label: job.label, weight: weightOf(job) })),
  }));
  const fitted = fitPairOrder(trainingPeople, { ...setting, top: base.minYours });
  return {
    ...base,
    intercept: fitted.intercept,
    weights: Object.fromEntries(FEATURES.map((feature, j) => [feature, fitted.coefficients[j]!])) as Record<Feature, number>,
  };
}

// The mean pair loss over the profiles with pairs among the labels keep accepts, and each one's.
function evaluate(people: Person[], formula: MatchFormula, keep: (key: string, job: LabelledJob) => boolean) {
  const profiles: Record<string, number> = {};
  for (const person of people) {
    const labelled = training(person).filter((job) => keep(person.key, job));
    const goods = labelled.some((job) => job.label === "GOOD");
    if (!goods || !labelled.some((job) => job.label !== "GOOD")) continue;
    profiles[person.key] = pairs(labelled, positions(yoursList(person, formula))).loss;
  }
  const losses = Object.values(profiles);
  return { loss: losses.reduce((a, b) => a + b, 0) / losses.length, profiles };
}

// A setting's loss on each fold when fitted on the others, and the live model's on the same folds, averaged over the
// folds of every seed.
function crossValidate(people: Person[], live: MatchFormula, settings: { lambda: number; tau: number }[]) {
  const sums = settings.map(() => ({ loss: 0, profiles: {} as Record<string, number> }));
  const liveSum = { loss: 0, profiles: {} as Record<string, number> };
  const runs = FOLDS * SEEDS.length;
  const add = (into: { loss: number; profiles: Record<string, number> }, result: ReturnType<typeof evaluate>) => {
    into.loss += result.loss / runs;
    for (const [key, loss] of Object.entries(result.profiles)) into.profiles[key] = (into.profiles[key] ?? 0) + loss / runs;
  };
  for (const seed of SEEDS) {
    const fold = folds(people, seed);
    for (let f = 0; f < FOLDS; f++) {
      const inFold = (key: string, job: LabelledJob) => fold.get(foldKey(key, job.id)) === f;
      add(liveSum, evaluate(people, live, inFold));
      settings.forEach((setting, s) => {
        const model = fit(people, (key, job) => !inFold(key, job), setting, live);
        add(sums[s]!, evaluate(people, model, inFold));
      });
    }
  }
  return { settings: sums, live: liveSum };
}

async function main() {
  const now = new Date();
  const live = MATCH_FORMULA;
  const created: string[] = [];
  try {
    const people: Person[] = [];
    for (const p of CALIBRATION_PROFILES) {
      const userId = await createUser(p);
      created.push(userId);
      // Confirming (createUser) embedded the profile and its role summaries, which loadFeatures compares each job with.
      const result = await scoreMatches(userId);
      if (result.errors.length > 0) throw new Error(`scoring ${p.key} failed: ${result.errors.join("; ")}`);
      people.push(await personOf(p.key, userId, live, now));
    }
    if (generations() > 0) throw new Error(`retraining made ${generations()} Gemini generation requests`);
    const labels = people.reduce((sum, person) => sum + training(person).length, 0);
    console.log(`${labels} training labels on open jobs (${[...TRAIN_SPLITS].join(", ")}), ${people.length} profiles`);

    const cv = crossValidate(people, live, SETTINGS);
    console.log(
      `\n${FOLDS}-fold cross-validated loss, mean of ${SEEDS.length} seeds (lower is better); the live model on the same held-out jobs ${cv.live.loss.toFixed(4)}`,
    );
    SETTINGS.forEach((s, i) =>
      console.log(`  lambda ${String(s.lambda).padEnd(6)} tau ${String(s.tau).padEnd(5)} ${cv.settings[i]!.loss.toFixed(4)}`),
    );
    // On a tie, the stronger penalty: the model nearer the plain logistic fit.
    const bestAt = SETTINGS.reduce((best, s, i) => {
      const [a, b] = [cv.settings[i]!.loss, cv.settings[best]!.loss];
      return a < b - 1e-12 || (Math.abs(a - b) <= 1e-12 && s.lambda > SETTINGS[best]!.lambda) ? i : best;
    }, 0);
    const best = SETTINGS[bestAt]!;
    const bestCv = cv.settings[bestAt]!;
    console.log(`\nbest: lambda ${best.lambda}, tau ${best.tau}`);
    for (const key of Object.keys(bestCv.profiles)) {
      const [n, l] = [bestCv.profiles[key]!, cv.live.profiles[key] ?? NaN];
      console.log(`  ${key.padEnd(30)} new ${n.toFixed(3)}  live ${l.toFixed(3)}${n > l + 0.03 ? "  (worse)" : ""}`);
    }

    const model = fit(people, () => true, best, live);
    const recorded = Object.entries(BASELINE.formulas).flatMap(([name, s]) => (s.test ? [`${name} ${s.test.loss.toFixed(4)}`] : []));
    if (recorded.length) console.log(`\nrecorded TEST losses (calibrate:check): ${recorded.join(", ")}`);
    console.log("\nweights            live       new");
    console.log(`  ${"intercept".padEnd(16)} ${live.intercept.toFixed(4).padStart(9)} ${model.intercept.toFixed(4).padStart(9)}`);
    for (const feature of FEATURES)
      console.log(
        `  ${feature.padEnd(16)} ${live.weights[feature].toFixed(4).padStart(9)} ${model.weights[feature].toFixed(4).padStart(9)}`,
      );

    if (!SAVE) {
      console.log("\nnot saved: run with --save to write it to weights.ts");
      return;
    }
    if (bestCv.loss > cv.live.loss && !FORCE) {
      console.log("\nnot saved: its cross-validated loss is above the live model's on the same jobs; --force saves it anyway");
      process.exitCode = 1;
      return;
    }
    const version = MODEL.version + 1;
    const about =
      `refitted on ${labels} calibration labels (lambda ${best.lambda}, tau ${best.tau}, cross-validated ` +
      `${bestCv.loss.toFixed(4)} against version ${MODEL.version}'s ${cv.live.loss.toFixed(4)} on the same jobs).`;
    writeFileSync(
      WEIGHTS_FILE,
      weightsFile({ version, trained: now.toISOString().slice(0, 10), intercept: model.intercept, weights: model.weights }, about),
    );
    console.log(`\nwrote version ${version} to ${WEIGHTS_FILE}: commit it, and each user's next scoring run uses it`);
  } finally {
    await deleteUsers(created);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => process.exit());
}
