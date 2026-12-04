import { loadProfileForScoring } from "../../database/queries/profiles.js";
import { getSetting, MATCH_FORMULA, setSetting } from "../../database/queries/settings.js";
import { readJobFacts } from "../src/jobs/ingest/jobFacts.js";
import { candidateFacts, checkFacts, type FactCheck } from "../src/matching/factChecks.js";
import { FEATURES, matchScore, probability, readMatchFormula, type Feature, type MatchFormula } from "../src/matching/matchFormula.js";
import { fitPairOrder, type TrainingPerson } from "../src/matching/pairFit.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "../src/matching/profileText.js";
import { scoreMatches } from "../src/matching/scoreMatches.js";
import { featuresOf, loadFeatures, type ScoredJob, type ShortlistArgs } from "../src/matching/shortlist.js";
import { roleSignals } from "../src/matching/signals.js";
import { roleTitles } from "../src/resumes/confirmProfile.js";
import { LEVELS } from "../src/resumes/profile.js";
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
// model is judged on the same held-out jobs. The best setting is then fitted on every training label. It's saved to
// the match_formula setting only when asked, and only when its cross-validated loss isn't above the live model's
// (which, when the live model was fitted on these labels, has seen them: retraining on the same labels keeps it).
// TEST and FINAL are left for calibrate:check. Users' applies aren't used: they give no job a user wouldn't want, so
// they can't order anything. Throwaway users are made for the calibration profiles (embedding each profile, nothing
// generated) and deleted at the end; real users aren't read.
//   npm run matching:retrain [-- --save] [--force]
//   --save: write the new model to the setting; --force: even when its cross-validated loss is above the live one's
const args = process.argv.slice(2);
const SAVE = args.includes("--save");
const FORCE = args.includes("--force");
const TRAIN_SPLITS = new Set(["tune", "validate", "pool"]);
const SETTINGS = [0.003, 0.01, 0.03].flatMap((lambda) => [0.25, 0.5].map((tau) => ({ lambda, tau })));
const FOLDS = 5;
const SEEDS = [11, 12, 13]; // cross-validation is repeated with each seed's folds and averaged: one split's loss is noisy
const db = { query: queryInParallel };

// A user's open jobs with their features and the caps their facts set, as one scoring run sees them.
interface Person {
  key: string;
  jobs: ScoredJob[];
  checks: FactCheck[];
  index: Map<string, number>; // job id to its place in jobs
}

const vector = (job: ScoredJob) => {
  const features = featuresOf(job);
  return FEATURES.map((feature) => features[feature]);
};

// What a scoring run would ask the shortlist for, without embedding anything.
async function personOf(key: string, userId: string, formula: MatchFormula, now: Date): Promise<Person> {
  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const profile = ScoringProfileSchema.safeParse(loaded);
  if (!profile.success) throw new Error(`${key} has no confirmed profile`);
  const details = profileDetails(profile.data, parsed);
  const candidate = candidateFacts(details);
  const roles = roleTitles(profile.data.wanted_roles);
  const shortlistArgs: ShortlistArgs = {
    userId,
    roles,
    signals: roleSignals(roles, candidate.level, candidate.credentials),
    useProfile: profile.data.profile_hash === profileHash(profileText(details)),
    levelAt: LEVELS.indexOf(candidate.level),
    formula,
  };
  const jobs = await loadFeatures(db, shortlistArgs);
  return {
    key,
    jobs,
    checks: jobs.map((job) => checkFacts(readJobFacts(job.facts), candidate, now)),
    index: new Map(jobs.map((job, i) => [job.job_id, i])),
  };
}

// The person's Yours list as a run with this model would save it, in the order list_matches shows it.
function yoursList(person: Person, formula: MatchFormula): { id: string; score: number }[] {
  const scored = person.jobs.map((job, i) => ({ id: job.job_id, p: probability(formula, featuresOf(job)), check: person.checks[i]! }));
  const likely = scored.filter((job) => job.p >= 0.5).length;
  return scored
    .sort((a, b) => b.p - a.p || (a.id < b.id ? 1 : -1))
    .slice(0, Math.max(formula.minYours, likely))
    .map((job) => ({ id: job.id, score: matchScore(formula, job.p, job.check) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? 1 : -1));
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
  const setting = await getSetting<unknown>(MATCH_FORMULA);
  const live = readMatchFormula(setting);
  const created: string[] = [];
  try {
    const people: Person[] = [];
    for (const p of CALIBRATION_PROFILES) {
      const userId = await createUser(p);
      created.push(userId);
      // A run embeds the profile and its role summaries, which loadFeatures compares each job with.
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
      console.log("\nnot saved: run with --save to make it the match_formula setting");
      return;
    }
    if (bestCv.loss > cv.live.loss && !FORCE) {
      console.log("\nnot saved: its cross-validated loss is above the live model's on the same jobs; --force saves it anyway");
      process.exitCode = 1;
      return;
    }
    const value = {
      ...(setting && typeof setting === "object" ? setting : {}),
      intercept: model.intercept,
      weights: model.weights,
      trained: {
        at: now.toISOString(),
        method: "pair order (pairFit.ts)",
        lambda: best.lambda,
        tau: best.tau,
        labels,
        cv: Number(bestCv.loss.toFixed(4)),
        liveCv: Number(cv.live.loss.toFixed(4)),
      },
    };
    // Cross-validation keeps the event loop busy for minutes, long enough for the API to close the idle connection
    // the save would reuse: one retry.
    await setSetting(MATCH_FORMULA, value).catch(() => setSetting(MATCH_FORMULA, value));
    console.log("\nsaved to the match_formula setting: the next scoring run of each user uses it");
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
