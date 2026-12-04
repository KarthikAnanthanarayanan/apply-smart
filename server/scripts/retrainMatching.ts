import { loadProfileForScoring } from "../../database/queries/profiles.js";
import { getSetting, MATCH_FORMULA, setSetting } from "../../database/queries/settings.js";
import { readJobFacts } from "../src/jobs/ingest/jobFacts.js";
import { candidateFacts, checkFacts, type FactCheck } from "../src/matching/factChecks.js";
import { fitLogistic, type Example } from "../src/matching/logistic.js";
import { FEATURES, matchScore, probability, readMatchFormula, type Feature, type MatchFormula } from "../src/matching/matchFormula.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema } from "../src/matching/profileText.js";
import { scoreMatches } from "../src/matching/scoreMatches.js";
import { loadFeatures, type ScoredJob, type ShortlistArgs } from "../src/matching/shortlist.js";
import { roleTitles } from "../src/resumes/confirmProfile.js";
import { LEVELS } from "../src/resumes/profile.js";
import { loadLatestResumeProfile } from "../src/resumes/resumes.js";
import { queryInParallel } from "../src/shared/database.js";
import {
  BASELINE,
  CALIBRATION_PROFILES,
  createUser,
  deleteUsers,
  generations,
  LABELS,
  pairs,
  positions,
  type LabelledJob,
  type PairScores,
} from "./calibration.js";

// Refits the match model (matchFormula.ts) against the jobs open now. It learns from the calibration labels of the
// tune split (labels.json: GOOD 1, BAD 0, OKAY half of each) and from what users did: every job a user applied to is
// a 1. An undone apply isn't kept (applied_at goes back to null), so there's no 0 from users. For each penalty it fits
// on those, and orders each calibration profile's Yours as the scoring run would, caps and all, and keeps the penalty
// whose order has the lowest loss on the validate split, the stronger on a tie. It reports that loss beside the live formula's and the
// recorded ones', and saves the new model to the match_formula setting only when asked, and only when it isn't worse
// than the live one on validate. The test split is left for calibrate:check. Throwaway users are made for the
// calibration profiles (embedding each profile, nothing generated) and deleted at the end; real users are only read.
//   npm run matching:retrain [-- --save] [--force] [--no-signals]
//   --save: write the new model to the setting; --force: even when it's worse on validate than the live one;
//   --no-signals: the labels alone
const args = process.argv.slice(2);
const SAVE = args.includes("--save");
const FORCE = args.includes("--force");
const SIGNALS = !args.includes("--no-signals");
const LAMBDAS = [0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100];
const OKAY_WEIGHT = 0.5;
const TRAIN = "tune";
const CHOOSE = "validate";
const db = { query: queryInParallel };

// A user's open jobs with their features and the caps their facts set, as one scoring run sees them.
interface Person {
  key: string;
  jobs: ScoredJob[];
  checks: FactCheck[];
}

// The model's features for a job, as the shortlist SQL works them out, its level one-hot.
function featuresOf(job: ScoredJob): Record<Feature, number> {
  const gap = job.level_gap;
  return {
    roleMatch: job.role_match,
    roleMatchGap: job.role_match_gap,
    fitZ: job.fit_z,
    hasAd: job.has_ad ? 1 : 0,
    levelBelow: gap !== null && gap < 0 ? 1 : 0,
    levelFits: gap === 0 ? 1 : 0,
    levelOneAbove: gap === 1 ? 1 : 0,
    levelTwoAbove: gap !== null && gap >= 2 ? 1 : 0,
  };
}

// What a scoring run would ask the shortlist for, without embedding anything: a profile whose embedding is for text it
// no longer has is read without its ad fits, as the run reads it when embedding fails.
async function personOf(key: string, userId: string, formula: MatchFormula, now: Date): Promise<Person | null> {
  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const profile = ScoringProfileSchema.safeParse(loaded);
  if (!profile.success) return null;
  const details = profileDetails(profile.data, parsed);
  const candidate = candidateFacts(details);
  const shortlistArgs: ShortlistArgs = {
    userId,
    roles: roleTitles(profile.data.wanted_roles),
    useProfile: profile.data.profile_hash === profileHash(profileText(details)),
    levelAt: LEVELS.indexOf(candidate.level),
    formula,
  };
  const jobs = await loadFeatures(db, shortlistArgs);
  return { key, jobs, checks: jobs.map((job) => checkFacts(readJobFacts(job.facts), candidate, now)) };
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

function labelled(person: Person, split: string): LabelledJob[] {
  const open = new Set(person.jobs.map((job) => job.job_id));
  return LABELS.profiles[person.key]!.jobs.filter((job) => job.split === split && open.has(job.id));
}

function evaluate(people: Person[], formula: MatchFormula, split: string): { loss: number; profiles: Record<string, PairScores> } {
  const profiles = Object.fromEntries(
    people.map((person) => [person.key, pairs(labelled(person, split), positions(yoursList(person, formula)))]),
  );
  const losses = Object.values(profiles).map((p) => p.loss);
  return { loss: losses.reduce((a, b) => a + b, 0) / losses.length, profiles };
}

const vector = (job: ScoredJob) => FEATURES.map((feature) => featuresOf(job)[feature]);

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
      // A run embeds the profile, which loadFeatures compares each ad with.
      const result = await scoreMatches(userId);
      if (result.errors.length > 0) throw new Error(`scoring ${p.key} failed: ${result.errors.join("; ")}`);
      const person = await personOf(p.key, userId, live, now);
      if (!person) throw new Error(`${p.key} has no confirmed profile`);
      people.push(person);
    }
    if (generations() > 0) throw new Error(`retraining made ${generations()} Gemini generation requests`);

    const examples: Example[] = [];
    for (const person of people) {
      const byId = new Map(person.jobs.map((job) => [job.job_id, job]));
      for (const job of labelled(person, TRAIN)) {
        const x = vector(byId.get(job.id)!);
        if (job.label === "OKAY") examples.push({ x, y: 1, weight: OKAY_WEIGHT }, { x, y: 0, weight: 1 - OKAY_WEIGHT });
        else examples.push({ x, y: job.label === "GOOD" ? 1 : 0, weight: 1 });
      }
    }
    const fromLabels = examples.length;
    let appliedUsers = 0;
    if (SIGNALS) {
      const { rows } = await queryInParallel<{
        user_id: string;
        jobs: string[];
      }>(
        `select user_id, array_agg(job_id) as jobs from job_matches
         where applied_at is not null and not (user_id = any($1)) group by user_id`,
        [created],
      );
      for (const row of rows) {
        const person = await personOf(row.user_id, row.user_id, live, now);
        if (!person) continue;
        appliedUsers++;
        const applied = new Set(row.jobs);
        for (const job of person.jobs) if (applied.has(job.job_id)) examples.push({ x: vector(job), y: 1, weight: 1 });
      }
    }
    console.log(
      `${fromLabels} examples from the ${TRAIN} labels (OKAY as half 1, half 0), ` +
        `${examples.length - fromLabels} open jobs applied to by ${appliedUsers} users`,
    );

    const fits = LAMBDAS.map((lambda) => {
      const fit = fitLogistic(examples, lambda);
      const formula: MatchFormula = {
        ...live,
        intercept: fit.intercept,
        weights: Object.fromEntries(FEATURES.map((feature, j) => [feature, fit.coefficients[j]!])) as Record<Feature, number>,
      };
      return { lambda, formula, train: evaluate(people, formula, TRAIN), choose: evaluate(people, formula, CHOOSE) };
    });
    console.log(`\n${CHOOSE} loss by penalty (lower is better):`);
    for (const f of fits)
      console.log(`  lambda ${String(f.lambda).padEnd(5)} ${CHOOSE} ${f.choose.loss.toFixed(4)}  ${TRAIN} ${f.train.loss.toFixed(4)}`);
    // On a tie, the stronger penalty: the simpler model.
    const best = fits.reduce((a, b) => (b.choose.loss <= a.choose.loss + 1e-12 ? b : a));
    const current = evaluate(people, live, CHOOSE);
    const recorded = Object.entries(BASELINE.formulas).flatMap(([name, s]) => (s[CHOOSE] ? [`${name} ${s[CHOOSE].loss.toFixed(4)}`] : []));
    console.log(
      `\nnew (lambda ${best.lambda}) ${CHOOSE} ${best.choose.loss.toFixed(4)}; live ${current.loss.toFixed(4)}` +
        (recorded.length ? `; recorded ${recorded.join(", ")}` : ""),
    );
    for (const key of Object.keys(best.choose.profiles))
      console.log(`  ${key.padEnd(22)} new ${best.choose.profiles[key]!.loss.toFixed(3)}  live ${current.profiles[key]!.loss.toFixed(3)}`);
    console.log("\nweights        live      new");
    console.log(`  intercept ${live.intercept.toFixed(4).padStart(9)} ${best.formula.intercept.toFixed(4).padStart(9)}`);
    for (const feature of FEATURES)
      console.log(
        `  ${feature.padEnd(14)} ${live.weights[feature].toFixed(4).padStart(9)} ${best.formula.weights[feature].toFixed(4).padStart(9)}`,
      );

    if (!SAVE) {
      console.log("\nnot saved: run with --save to make it the match_formula setting");
      return;
    }
    if (best.choose.loss > current.loss && !FORCE) {
      console.log(`\nnot saved: worse than the live model on ${CHOOSE}; --force saves it anyway`);
      process.exitCode = 1;
      return;
    }
    const { intercept, weights } = best.formula;
    await setSetting(MATCH_FORMULA, {
      ...(setting && typeof setting === "object" ? setting : {}),
      intercept,
      weights,
      trained: {
        at: now.toISOString(),
        lambda: best.lambda,
        okayWeight: OKAY_WEIGHT,
        examples: { labels: fromLabels, applied: examples.length - fromLabels },
        [CHOOSE]: Number(best.choose.loss.toFixed(4)),
      },
    });
    console.log("\nsaved to the match_formula setting: the next scoring run of each user uses it");
  } finally {
    await deleteUsers(created);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
