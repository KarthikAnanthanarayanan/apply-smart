import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { supabase } from "../../database/client.js";
import { createProfileIfMissing, loadProfileForScoring } from "../../database/queries/profiles.js";
import { saveParsedProfile } from "../../database/queries/resumes.js";
import { geminiClient } from "../src/ai/llm/client/client.js";
import { baseTitle } from "../src/jobs/ingest/baseTitle.js";
import { listMatches } from "../src/matching/listMatches.js";
import {
  FEATURES,
  formulaWith,
  MATCH_FORMULA,
  MAX_SCORE,
  matchScore,
  probability,
  weightsFile,
  type Feature,
  type MatchFormula,
} from "../src/matching/matchFormula.js";
import {
  clampToLive,
  enoughData,
  MIN_ACTIONS,
  MIN_USERS,
  passesGate,
  splitByTime,
  usableLabels,
  userLabels,
  type FeedbackLabel,
  type FeedbackRow,
} from "../src/matching/feedbackLabels.js";
import { fitPairOrder, type TrainingPerson } from "../src/matching/pairFit.js";
import { scoreMatches, scoringArgs, scoringInputs } from "../src/matching/scoreMatches.js";
import { featuresOf, loadFeatures, type ScoredJob, type ScoringStats } from "../src/matching/shortlist.js";
import { MODEL } from "../src/matching/weights.js";
import { confirmProfile } from "../src/resumes/confirmProfile.js";
import { ResumeProfileSchema } from "../src/resumes/profile.js";
import { loadLatestResumeProfile } from "../src/resumes/resumes.js";
import { queryInParallel } from "../src/shared/database.js";

// The match model's calibration, in two modes over the same frozen labels (server/src/test-resumes/calibration):
//   npm run calibrate [-- check options]: checks the trained model (weights.ts) against the labels, and fails when a
//     must-pass check does (below);
//   npm run calibrate -- --retrain [--save] [--force]: refits the model on the labels and, with --save, writes it to
//     weights.ts as the next version (below);
//   npm run calibrate -- --with-feedback [--save]: refits it on the labels and real users' behaviour (user_job_feedback),
//     and with --save writes it only when it's no worse on both holdouts (below).
// All three make throwaway users for the calibration profiles and delete them at the end, and fail if anything asks Gemini
// to generate text.

// --- shared

// What checking and retraining share: the labelled calibration profiles (server/src/test-resumes/
// calibration), throwaway users made from them, and the pair loss each ordering is judged by.
const CALIBRATION_DIR = path.resolve(import.meta.dirname, "../src/test-resumes/calibration");

type Label = "GOOD" | "OKAY" | "BAD";
interface LabelledJob {
  id: string;
  title: string;
  company: string;
  label: Label;
  split: string;
  category?: number; // the kind of case it is for its profile: an index of Labels.categories.names
  weight?: number; // how much a real user's label counts (feedbackLabels.ts); a calibration label counts 1
}
interface Labels {
  profiles: Record<string, { level: string; roles: string[]; jobs: LabelledJob[] }>;
  categories: { names: string[]; yours: number[] }; // yours: each category's share of the jobs in v2's Yours lists
}
interface CalibrationProfile {
  key: string;
  label: string;
  roles: string[];
  level: string;
  profile: unknown;
}
interface PairScores {
  goodOverBad: number;
  goodOverOkay: number;
  loss: number;
}
interface Baseline {
  about: string;
  measured: string;
  formulas: Record<
    string,
    Record<
      string,
      { loss: number; profiles: Record<string, PairScores>; categories?: Record<string, { pairs: number; right: number; loss: number }> }
    >
  >;
}

const LABELS = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "labels.json"), "utf8")) as Labels;
const CALIBRATION_PROFILES = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "profiles.json"), "utf8")) as CalibrationProfile[];
const BASELINE_FILE = path.join(CALIBRATION_DIR, "baseline.json");

// The FINAL held-out labels (final.json), for one last check of a finished model only: never trained or tuned on.
function finalLabels(): Labels["profiles"] {
  const final = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "final.json"), "utf8")) as Pick<Labels, "profiles">;
  return final.profiles;
}

const CATEGORY_WEIGHT_RANGE = [0.25, 4] as const;

// How much each training job counts: its category's share of Yours (Labels.categories.yours) over its share of these
// jobs, kept within CATEGORY_WEIGHT_RANGE, so training counts each kind of job about as often as Yours shows it. A job
// with no category counts 1.
function categoryWeights(jobs: LabelledJob[]): (job: LabelledJob) => number {
  const counts = new Map<number, number>();
  for (const job of jobs) if (job.category !== undefined) counts.set(job.category, (counts.get(job.category) ?? 0) + 1);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const [low, high] = CATEGORY_WEIGHT_RANGE;
  return (job) => {
    if (job.category === undefined) return 1;
    const share = (counts.get(job.category) ?? 0) / total;
    return share > 0 ? Math.min(high, Math.max(low, (LABELS.categories.yours[job.category] ?? 0) / share)) : 1;
  };
}
const BASELINE = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;

// Gemini text generation requests made since the script started: the checks may embed, never generate.
let generated = 0;
const ai = geminiClient();
const generate = ai.models.generateContent.bind(ai.models);
ai.models.generateContent = (async (params: Parameters<typeof generate>[0]) => {
  generated++;
  return generate(params);
}) as typeof ai.models.generateContent;
const generations = () => generated;

async function query<T>(run: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await run;
  if (error) throw new Error(error.message);
  return data as T;
}

// A user with the profile's parsed resume, roles and level, confirmed as the profile page confirms one (which embeds
// the profile and any new role summary), without queueing a scoring run.
async function createUser(p: CalibrationProfile): Promise<string> {
  const { data, error } = await supabase.auth.admin.createUser({
    email: `calibration-${p.key}-${randomUUID().slice(0, 8)}@example.com`,
    email_confirm: true,
  });
  if (error) throw error;
  const userId = data.user.id;
  await createProfileIfMissing(userId);
  const parsed = ResumeProfileSchema.parse(p.profile);
  const resume = await query<{ id: string }>(
    supabase
      .from("resumes")
      .insert({ user_id: userId, file_path: `${userId}/calibration.txt`, file_hash: randomUUID() })
      .select("id")
      .single(),
  );
  if (!(await saveParsedProfile(resume.id, parsed))) throw new Error(`saving ${p.key}'s resume failed`);
  const confirmed = await confirmProfile({ queue: async () => {}, lastRunFailed: async () => false }, userId, {
    wanted_roles: p.roles,
    level: p.level,
    education: parsed.education,
    experience: parsed.experience,
    projects: parsed.projects,
  });
  if (!confirmed.ok) throw new Error(`confirming ${p.key} failed: ${confirmed.reason}`);
  return userId;
}

// Deleting a throwaway user deletes their profile, and with it their resumes and matches (on delete cascade). Tried
// twice: after retraining's minutes of cross-validation the first request can find its idle connection closed.
async function deleteUsers(ids: string[], quiet = false): Promise<void> {
  for (const id of ids) {
    let { error } = await supabase.auth.admin.deleteUser(id);
    if (error && error.status !== 404) ({ error } = await supabase.auth.admin.deleteUser(id));
    if (error && error.status !== 404) throw new Error(`Could not delete user ${id}: ${error.message}`);
  }
  if (!quiet) console.log(`deleted ${ids.length} calibration users`);
}

const INF = Number.MAX_SAFE_INTEGER;

// Positions in a list ordered by score, then job id descending as list_matches orders a run's matches; jobs with the
// same score share the first one's position.
function positions(list: { id: string; score: number }[]): Map<string, number> {
  const pos = new Map<string, number>();
  const firstOf = new Map<number, number>();
  list.forEach((item, i) => {
    if (!firstOf.has(item.score)) firstOf.set(item.score, i);
    pos.set(item.id, firstOf.get(item.score)!);
  });
  return pos;
}

// The share of GOOD-BAD and GOOD-OKAY pairs whose GOOD ranks higher, and the loss calibration minimises (the wrong
// share of each kind of pair, summed): a job off the list ranks below every listed one, two off it or two with the
// same score tie (half right), and a wrong pair whose GOOD is off the list counts twice.
function pairs(labelled: LabelledJob[], pos: Map<string, number>): PairScores {
  const at = (id: string) => pos.get(id) ?? INF;
  const result = { goodOverBad: 1, goodOverOkay: 1, loss: 0 };
  for (const [other, key] of [
    ["BAD", "goodOverBad"],
    ["OKAY", "goodOverOkay"],
  ] as const) {
    let right = 0;
    let wrong = 0;
    let n = 0;
    for (const good of labelled.filter((job) => job.label === "GOOD"))
      for (const job of labelled.filter((j) => j.label === other)) {
        n++;
        const c = at(good.id) < at(job.id) ? 1 : at(good.id) === at(job.id) ? 0.5 : 0;
        right += c;
        wrong += (1 - c) * (at(good.id) === INF ? 2 : 1);
      }
    if (n > 0) {
      result[key] = right / n;
      result.loss += wrong / n;
    }
  }
  return result;
}

// --- checking

// Reruns every calibration check against the jobs open now, without tuning anything: for each labelled profile in
// server/src/test-resumes/calibration it creates a throwaway user with that profile's parsed resume, scores them with
// the real scoring run and the trained model (weights.ts), reads their Yours list through the matches API page by page,
// and judges the order against the frozen labels (labels.json) of the split asked for. Labelled jobs no longer open
// are left out. Each formula in baseline.json (the old formula as it ran before calibration, and any run recorded with
// --record) is shown beside it, and Q1 compares the live formula with the old one. Confirming each profile embeds it
// and any new role summary; a run that asks Gemini to generate anything fails. The users are deleted at the end. Each split
// also shows how the pairs of each kind of job (labels.json categories) are ordered. The final split is the FINAL
// held-out set (final.json): run it once, on a finished model. --formula scores with a formula file (any of
// matchFormula.ts's MATCH_FORMULA values) over the trained model (weights.ts), to measure another model the same way.
//   npm run calibrate [-- --split validate,test|pool|final] [--formula <file>] [--record <name>] [--out <file>] [profile key ...]
// Q1 (beats the old formula overall on test), Q8 and D1 must pass: the exit code is 1 when one doesn't. Every other
// check is reported only. The logic checks L1-L5 are unit tests (npm test).
const checkArgs = process.argv.slice(2).filter((arg) => !["--retrain", "--with-feedback", "--save"].includes(arg));
const option = (name: string) => {
  const at = checkArgs.indexOf(name);
  return at === -1 ? undefined : checkArgs.splice(at, 2)[1];
};
const splits = (option("--split") ?? "validate,test").split(",");
const record = option("--record");
const formulaFile = option("--formula");
const FORMULA = formulaFile ? formulaWith(JSON.parse(readFileSync(formulaFile, "utf8"))) : MATCH_FORMULA;
const out =
  option("--out") ??
  path.resolve(import.meta.dirname, `../data/calibration/${new Date().toISOString().slice(0, 16).replace(/:/g, "")}.json`);
const PROFILES = CALIBRATION_PROFILES.filter((p) => checkArgs.length === 0 || checkArgs.includes(p.key));

const SENIOR_TITLE = /\b(senior|snr|sr\.?|lead|leading|principal|staff|manager|head of|director|chief|supervisor)\b/i;
const VARIANT_WORDS =
  /\b(graduate|grad|junior|jnr|intern|internship|associate|entry|trainee|cadet|apprentice|full.?stack|front.?end|back.?end)\b/i;
const STAGE_TITLE =
  /\b(graduates?|grads?|junior|jnr|jr|interns?|internships?|trainees?|traineeships?|entry[- ]level|cadets?|apprentices?|apprenticeships?)\b/i;
const BANDS: [number, number][] = [
  [0, 20],
  [20, 50],
  [50, 100],
  [100, 150],
  [150, 250],
];

// Every open job's summary similarity to each role's and its ad's to the profile, as the shortlist SQL works them out.
interface Job {
  id: string;
  title: string;
  t: (number | null)[];
  r: number | null;
  facts: unknown;
}

// One profile's list as Yours shows it.
interface Ranked {
  key: string;
  level: string;
  roles: string[];
  jobs: Map<string, Job>;
  best: number[];
  yours: { id: string; score: number }[];
  likely: number; // open jobs not applied to scoring the cutoff or more
}

async function rank(p: CalibrationProfile, userId: string): Promise<Ranked> {
  const result = await scoreMatches(userId, undefined, { formula: FORMULA });
  const stats: ScoringStats | null = result.stats;
  if (result.errors.length > 0 || !stats) throw new Error(`scoring ${p.key} failed: ${result.errors.join("; ")}`);

  const yours: { id: string; score: number }[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await listMatches(userId, { view: "yours", limit: "100", ...(cursor ? { cursor } : {}) });
    if (!page.ok) throw new Error(`listing ${p.key}'s matches failed: ${page.reason}`);
    yours.push(...page.matches.map((match) => ({ id: match.jobId, score: match.matchScore ?? 0 }))); // Yours is always scored
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  const [loaded, parsed] = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)]);
  const scoring = scoringInputs(loaded, parsed, new Date())!.roles;
  const roles = scoring.map((role) => role.title);
  const { rows } = await queryInParallel<{ id: string; title: string; t: (number | null)[]; r: number | null; facts: unknown }>(
    `select j.id, j.title,
            array[${scoring.map((_, i) => `1 - (j.summary_embedding <=> (select embedding from role_summaries where summary = $${i + 2}))`).join(", ")}]::float8[] as t,
            1 - (j.content_embedding <=> (select profile_embedding from profiles where id = $1)) as r,
            j.raw_data->'facts' as facts
     from jobs j where j.summary_embedding is not null`,
    [userId, ...scoring.map((role) => role.signals.summary)],
  );
  const jobs = new Map(rows.map((row) => [row.id, row]));
  const best = roles.map((_, i) => Math.max(...rows.map((row) => row.t[i] ?? -1)));
  return { key: p.key, level: p.level, roles, jobs, best, yours, likely: stats.overCutoff };
}

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return Number.isInteger(mid) ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[Math.floor(mid)]!;
};
const pct = (x: number) => `${Math.round(100 * x)}%`;

const MUST_PASS = new Set(["Q1", "Q8", "D1"]);
const CHECKS = ["Q1", "Q8", "D1", "R1", "R2", "R3", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q9", "D2", "D3", "D4", "D5", "S1"];

// A stripped title up to its first bracket or separator: "software engineer (sydney)" is "software engineer".
function coreTitle(title: string): string {
  const base = baseTitle(title.toLowerCase().replace(/\s+/g, " ").trim());
  const core = base.split(/\s*[([|,–—]|\s+-\s+|\s+for\s+|\s+at\s+/)[0]!.trim();
  return core.replace(/^(for|an?)\s+/, "") || base;
}

// A profile's labels for these splits, and every label of its set (labels.json, or final.json for final).
function labelsOf(key: string, split: string[]): { all: LabelledJob[]; labelled: LabelledJob[] } {
  if (split.includes("final")) {
    const all = finalLabels()[key]?.jobs ?? [];
    return { all, labelled: all };
  }
  const all = LABELS.profiles[key]!.jobs;
  return { all, labelled: all.filter((job) => split.includes(job.split)) };
}

interface CategoryResult {
  pairs: number; // GOOD-BAD and GOOD-OKAY pairs with a job of the category, over every profile
  right: number; // the share of them ordered right (ties half)
  loss: number; // their wrong share, a wrong pair whose GOOD is off the list counting twice (as pairs())
}

// How the pairs with a job of each category are ordered, over every profile.
function byCategory(items: { labelled: LabelledJob[]; pos: Map<string, number> }[]): Record<string, CategoryResult> {
  const sums = new Map<string, { pairs: number; right: number; wrong: number }>();
  for (const { labelled, pos } of items) {
    const at = (id: string) => pos.get(id) ?? INF;
    for (const good of labelled.filter((job) => job.label === "GOOD"))
      for (const other of labelled.filter((job) => job.label !== "GOOD")) {
        const c = at(good.id) < at(other.id) ? 1 : at(good.id) === at(other.id) ? 0.5 : 0;
        const wrong = (1 - c) * (at(good.id) === INF ? 2 : 1);
        const names = new Set(
          [good, other].map((job) =>
            job.category === undefined ? "uncategorised" : (LABELS.categories.names[job.category] ?? "uncategorised"),
          ),
        );
        for (const name of names) {
          const sum = sums.get(name) ?? { pairs: 0, right: 0, wrong: 0 };
          sums.set(name, { pairs: sum.pairs + 1, right: sum.right + c, wrong: sum.wrong + wrong });
        }
      }
  }
  return Object.fromEntries(
    [...sums]
      .sort((a, b) => b[1].pairs - a[1].pairs)
      .map(([name, sum]) => [name, { pairs: sum.pairs, right: sum.right / sum.pairs, loss: sum.wrong / sum.pairs }]),
  );
}

function checkSplit(ranked: Ranked[], split: string[], minYours: number) {
  const fails: Record<string, string[]> = Object.fromEntries(CHECKS.map((c) => [c, []]));
  const profiles: Record<string, ProfileResult> = {};
  const forCategories: { labelled: LabelledJob[]; pos: Map<string, number> }[] = [];
  let newLoss = 0;
  let judged = 0; // profiles with a GOOD job and another among this split's labels: the loss is their mean
  for (const r of ranked) {
    const sets = labelsOf(r.key, split);
    const all = sets.all;
    const labelled = sets.labelled.filter((job) => r.jobs.has(job.id));
    const label = new Map(labelled.map((job) => [job.id, job]));
    const name = (id: string) => `${r.jobs.get(id)?.title ?? id}${label.has(id) ? ` (${label.get(id)!.company})` : ""}`;
    const pos = positions(r.yours);
    const order = new Map(r.yours.map((y, i) => [y.id, i]));
    const score = new Map(r.yours.map((y) => [y.id, y.score]));
    const now = pairs(labelled, pos);
    if (labelled.some((job) => job.label === "GOOD") && labelled.some((job) => job.label !== "GOOD")) {
      newLoss += now.loss;
      judged++;
    }
    forCategories.push({ labelled, pos });
    const ids = r.yours.map((y) => y.id);
    const scores = r.yours.map((y) => y.score);
    const goods = labelled.filter((job) => job.label === "GOOD");
    const rankOf = (id: string) => order.get(id) ?? INF;

    // Q8, D1
    if (r.yours.length < Math.min(minYours, r.jobs.size)) fails.Q8!.push(`${r.key}: Yours lists ${r.yours.length}`);
    if (scores.some((s) => s <= 0 || s >= 100)) fails.D1!.push(r.key);

    // R1
    const bands = BANDS.map(([a, b]) => {
      const ls = ids.slice(a, b).flatMap((id) => (label.has(id) ? [label.get(id)!.label] : []));
      return {
        n: ls.length,
        GOOD: ls.filter((l) => l === "GOOD").length,
        OKAY: ls.filter((l) => l === "OKAY").length,
        BAD: ls.filter((l) => l === "BAD").length,
      };
    });
    const shares = bands.filter((b) => b.n > 0).map((b) => b.GOOD / b.n);
    if (shares.some((s, i) => i > 0 && s > shares[i - 1]! + 1e-9))
      fails.R1!.push(`${r.key}: GOOD share by band ${shares.map(pct).join(" ")}`);
    const top100 = ids.slice(0, 100).filter((id) => label.has(id));
    const bad100 = top100.filter((id) => label.get(id)!.label === "BAD");
    if (top100.length && bad100.length > 0.1 * top100.length)
      fails.R1!.push(`${r.key}: ${bad100.length} of ${top100.length} labelled in the top 100 BAD`);
    // R2
    const top50 = ids.slice(0, 50).filter((id) => label.has(id));
    const lastGood = top50.map((id) => label.get(id)!.label).lastIndexOf("GOOD");
    const badAbove = top50.filter((id, i) => i < lastGood && label.get(id)!.label === "BAD");
    if (badAbove.length) fails.R2!.push(`${r.key}: ${badAbove.map((id) => `${name(id)} #${rankOf(id) + 1}`).join("; ")}`);
    // R3
    const lowestStrong = Math.max(-1, ...ids.flatMap((id, i) => (scores[i]! >= 40 ? [i] : [])));
    const weakHigh = ids.filter((id, i) => scores[i]! < 40 && i < lowestStrong);
    if (weakHigh.length) fails.R3!.push(`${r.key}: ${weakHigh.length} under-40 jobs above a listed 40+ job`);
    // Q2
    const nonBad = all.filter((job) => job.label !== "BAD").length;
    if (nonBad < 10) {
      const worstOk = Math.max(-1, ...labelled.filter((j) => j.label !== "BAD").map((j) => rankOf(j.id)));
      const bestBad = Math.min(INF, ...labelled.filter((j) => j.label === "BAD").map((j) => rankOf(j.id)));
      if (worstOk >= bestBad) fails.Q2!.push(`${r.key} (fewer than 10 non-BAD jobs): a BAD job ranks above a non-BAD one`);
    } else {
      const bad10 = ids.slice(0, 10).filter((id) => label.get(id)?.label === "BAD");
      if (bad10.length) fails.Q2!.push(`${r.key}: ${bad10.map(name).join("; ")}`);
    }
    // Q3
    const byRank = [...labelled].sort((a, b) => rankOf(a.id) - rankOf(b.id));
    const k = Math.min(20, goods.length);
    const totalGood = all.filter((job) => job.label === "GOOD").length;
    const literal = ids.slice(0, 20).filter((id) => label.has(id));
    if (totalGood < 20) {
      const worstGood = Math.max(-1, ...goods.map((j) => rankOf(j.id)));
      const bestBad = Math.min(INF, ...labelled.filter((j) => j.label === "BAD").map((j) => rankOf(j.id)));
      if (goods.length && worstGood >= bestBad) fails.Q3!.push(`${r.key} (fewer than 20 GOOD jobs): a BAD job ranks above a GOOD one`);
    } else if (k && byRank.slice(0, k).filter((j) => j.label === "GOOD").length < 0.8 * k) {
      const topK = byRank.slice(0, k);
      fails.Q3!.push(
        `${r.key}: ${topK.filter((j) => j.label === "GOOD").length}/${k} GOOD: ` +
          topK
            .filter((j) => j.label !== "GOOD")
            .map((j) => `${name(j.id)} ${j.label}`)
            .join("; "),
      );
    }
    // Q4
    const half = median(scores) ?? 0;
    for (const job of goods)
      if (VARIANT_WORDS.test(r.jobs.get(job.id)!.title) && (!score.has(job.id) || score.get(job.id)! < half))
        fails.Q4!.push(`${r.key}: ${name(job.id)} ${score.has(job.id) ? `scores ${score.get(job.id)}, median ${half}` : "not listed"}`);
    // Q5
    const goodMedian = median(goods.flatMap((j) => (score.has(j.id) ? [score.get(j.id)!] : [])));
    for (const job of labelled) {
      const t = r.jobs.get(job.id)!.t;
      const exact = t.some((x, i) => x !== null && x >= r.best[i]! - 0.005);
      if (exact && job.label === "BAD" && score.has(job.id) && goodMedian !== null && score.get(job.id)! >= goodMedian)
        fails.Q5!.push(`${r.key}: ${name(job.id)} BAD scores ${score.get(job.id)}, GOOD median ${goodMedian}`);
    }
    // Q6
    if (r.level === "entry") {
      const senior = ids.slice(0, 10).filter((id) => SENIOR_TITLE.test(r.jobs.get(id)!.title));
      if (senior.length) fails.Q6!.push(`${r.key}: ${senior.map(name).join("; ")}`);
    }
    // Q7
    const missed = goods.filter((job) => !score.has(job.id));
    if (missed.length >= 2) fails.Q7!.push(`${r.key}: ${missed.map((j) => name(j.id)).join("; ")}`);
    // Q9: a job's role is the one its summary is nearest
    const roleOf = (id: string) => {
      const t = r.jobs.get(id)!.t.map((x) => x ?? -1);
      return t.indexOf(Math.max(...t));
    };
    if (r.roles.length >= 3) {
      const counts = r.roles.map((_, i) => ids.slice(0, 20).filter((id) => roleOf(id) === i).length);
      if (Math.min(...counts) < 1) fails.Q9!.push(`${r.key}: top 20 by role ${counts.join("/")}`);
      const top = new Set(ids.slice(0, 20));
      const crowd = goods
        .filter((g) => !top.has(g.id))
        .flatMap((g) =>
          [...top]
            .filter((o) => label.has(o) && label.get(o)!.label !== "GOOD" && roleOf(o) !== roleOf(g.id))
            .map((o) => [g.id, o] as const),
        );
      if (crowd.length)
        fails.Q9!.push(`${r.key}: ${crowd.length} crowding pairs, e.g. GOOD ${name(crowd[0]![0])} out, ${name(crowd[0]![1])} in`);
    }
    // D2
    const counts = new Map<number, number>();
    for (const s of scores) if (s > 15) counts.set(s, (counts.get(s) ?? 0) + 1);
    const [commonest, times] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    if (times > 0.05 * scores.length) fails.D2!.push(`${r.key}: ${times} of ${scores.length} score ${commonest}`);
    // D3
    const span = scores[0]! - scores[Math.min(19, scores.length - 1)]!;
    const top20 = ids.slice(0, 20).filter((id) => label.has(id));
    if (span < 15 && !(top20.length && top20.filter((id) => label.get(id)!.label === "GOOD").length > 0.5 * top20.length))
      fails.D3!.push(`${r.key}: the top 20 spans ${span} and isn't mostly GOOD`);
    // D4
    const med = Object.fromEntries(
      (["GOOD", "OKAY", "BAD"] as const).map((l) => [
        l,
        median(labelled.flatMap((j) => (j.label === l && score.has(j.id) ? [score.get(j.id)!] : []))),
      ]),
    ) as Record<Label, number | null>;
    if (med.GOOD !== null && med.GOOD < 70) fails.D4!.push(`${r.key}: median GOOD ${med.GOOD}`);
    if (med.GOOD !== null && med.OKAY !== null && med.GOOD < med.OKAY + 10)
      fails.D4!.push(`${r.key}: median GOOD ${med.GOOD}, OKAY ${med.OKAY}`);
    if (med.OKAY !== null && med.BAD !== null && med.OKAY < med.BAD + 10)
      fails.D4!.push(`${r.key}: median OKAY ${med.OKAY}, BAD ${med.BAD}`);
    const high = labelled.filter((j) => (score.get(j.id) ?? 0) >= 85);
    if (high.length && high.filter((j) => j.label === "GOOD").length < 0.9 * high.length)
      fails.D4!.push(`${r.key}: ${high.filter((j) => j.label === "GOOD").length} of ${high.length} scoring 85+ GOOD`);
    // D5
    const histogram = Array.from({ length: 10 }, (_, b) => scores.filter((s) => Math.min(9, Math.floor(s / 10)) === b).length);
    if (Math.max(...histogram) > 0.5 * scores.length || histogram.filter((n) => n > 0).length < 4)
      fails.D5!.push(`${r.key}: ${histogram.join(" ")}`);
    // S1: for an entry-level profile, a GOOD graduate, junior or trainee job ranks above each open job with the same
    // title and no stage or seniority word ("Graduate Software Engineer" above "Software Engineer")
    let stage = { right: 0, n: 0 };
    if (r.level === "entry") {
      const plain = new Map<string, string[]>();
      for (const job of r.jobs.values()) {
        const t = job.title.toLowerCase().replace(/\s+/g, " ").trim();
        if (baseTitle(t) === t) plain.set(coreTitle(t), [...(plain.get(coreTitle(t)) ?? []), job.id]);
      }
      const below: string[] = [];
      for (const good of goods.filter((g) => STAGE_TITLE.test(r.jobs.get(g.id)!.title)))
        for (const other of plain.get(coreTitle(r.jobs.get(good.id)!.title)) ?? []) {
          const [g, o] = [pos.get(good.id) ?? INF, pos.get(other) ?? INF];
          const c = g < o ? 1 : g === o ? 0.5 : 0;
          stage = { right: stage.right + c, n: stage.n + 1 };
          if (c < 1) below.push(`${name(good.id)} not above ${name(other)}`);
        }
      if (below.length)
        fails.S1!.push(`${r.key}: ${pct(stage.right / stage.n)} of ${stage.n} pairs right, e.g. ${below.slice(0, 3).join("; ")}`);
    }

    profiles[r.key] = {
      yours: r.yours.length,
      likely: r.likely,
      labelled: labelled.length,
      pairs: now,
      bands,
      literalTop20: `${literal.filter((id) => label.get(id)!.label === "GOOD").length}/${literal.length} GOOD`,
      strongModerateWeak: [
        scores.filter((s) => s >= 60).length,
        scores.filter((s) => s >= 40 && s < 60).length,
        scores.filter((s) => s < 40).length,
      ],
      histogram,
      medians: med,
      stage: stage.n ? stage.right / stage.n : null,
    };
  }
  newLoss /= Math.max(judged, 1);
  const old = split.length === 1 ? BASELINE.formulas.old?.[split[0]!] : undefined;
  if (old && !(newLoss < old.loss)) fails.Q1!.push(`overall loss ${newLoss.toFixed(3)}, the old formula's ${old.loss.toFixed(3)}`);
  return { fails, profiles, loss: newLoss, categories: byCategory(forCategories) };
}

interface ProfileResult {
  yours: number;
  likely: number;
  labelled: number;
  pairs: PairScores;
  bands: { n: number; GOOD: number; OKAY: number; BAD: number }[];
  literalTop20: string;
  strongModerateWeak: number[];
  histogram: number[];
  medians: Record<Label, number | null>;
  stage: number | null; // S1's share of pairs right
}

function print(split: string, result: ReturnType<typeof checkSplit>) {
  const baselines = Object.entries(BASELINE.formulas).flatMap(([name, splitsOf]) =>
    splitsOf[split] ? [[name, splitsOf[split]!] as const] : [],
  );
  console.log(
    `\n=== ${split}: loss ${result.loss.toFixed(3)}` +
      baselines.map(([name, b]) => `, ${name} ${b.loss.toFixed(3)}`).join("") +
      " (lower is better)",
  );
  for (const [key, p] of Object.entries(result.profiles)) {
    const others = baselines.flatMap(([name, b]) => {
      const o = b.profiles[key];
      return o ? [`${name} ${pct(o.goodOverBad)} ${pct(o.goodOverOkay)}`] : [];
    });
    console.log(
      `  ${key.padEnd(22)} Yours ${p.yours} (${p.likely} scoring the cutoff or more) | GOOD>BAD ${pct(p.pairs.goodOverBad)} GOOD>OKAY ${pct(p.pairs.goodOverOkay)}` +
        (others.length ? ` (${others.join("; ")})` : "") +
        ` | 60+/40-59/<40 ${p.strongModerateWeak.join("/")} | top 20 ${p.literalTop20}`,
    );
    console.log(
      `  ${"".padEnd(22)} bands G/O/B ${p.bands.map((b) => `${b.GOOD}/${b.OKAY}/${b.BAD}`).join("  ")} | histogram ${p.histogram.join(" ")}`,
    );
  }
  console.log("  pairs by kind of job (a pair counts for each kind it has): pairs, ordered right, loss");
  for (const [name, c] of Object.entries(result.categories))
    console.log(`    ${name.padEnd(48)} ${String(c.pairs).padStart(6)} ${pct(c.right).padStart(5)} ${c.loss.toFixed(3)}`);
  for (const check of CHECKS) {
    const failed = result.fails[check]!;
    console.log(`${check} ${failed.length ? "FAIL" : "pass"}${MUST_PASS.has(check) ? " (must pass)" : ""}`);
    for (const line of failed) console.log(`    ${line}`);
  }
}

async function check() {
  mkdirSync(path.dirname(out), { recursive: true });
  const { minYours } = FORMULA;
  const created: string[] = [];
  const ranked: Ranked[] = [];
  try {
    for (const p of PROFILES) {
      const userId = await createUser(p);
      created.push(userId);
      ranked.push(await rank(p, userId));
      console.log(`${p.key}: Yours lists ${ranked.at(-1)!.yours.length}`);
    }
    if (generations() > 0) throw new Error(`the check made ${generations()} Gemini generation requests`);
    const results: Record<string, ReturnType<typeof checkSplit>> = {};
    for (const split of splits) {
      results[split] = checkSplit(ranked, [split], minYours);
      print(split, results[split]!);
    }
    writeFileSync(out, JSON.stringify(results, null, 1));
    console.log(`\nresults in ${out}`);
    if (record) {
      BASELINE.formulas[record] = Object.fromEntries(
        Object.entries(results).map(([split, result]) => [
          split,
          {
            loss: Number(result.loss.toFixed(4)),
            categories: result.categories,
            profiles: Object.fromEntries(Object.entries(result.profiles).map(([key, p]) => [key, p.pairs])),
          },
        ]),
      );
      writeFileSync(BASELINE_FILE, `${JSON.stringify(BASELINE, null, 2)}\n`);
      console.log(`recorded as "${record}" in ${BASELINE_FILE}`);
    }
    const failed = Object.entries(results).flatMap(([split, result]) =>
      [...MUST_PASS].filter((c) => result.fails[c]!.length > 0 && (c !== "Q1" || split === "test")).map((c) => `${c} on ${split}`),
    );
    if (failed.length) {
      console.log(`must-pass checks failed: ${failed.join(", ")}`);
      process.exitCode = 1;
    }
  } finally {
    await deleteUsers(created);
  }
}

// --- retraining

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
// TEST and FINAL are left for the check. Real users' behaviour is used only with --with-feedback (below). Throwaway
// users are made for the calibration profiles (embedding each profile, nothing generated) and deleted at the end; real
// users aren't read.
//   npm run calibrate -- --retrain [--save] [--force]
//   --save: write the new model to weights.ts; --force: even when its cross-validated loss is above the live one's
const SAVE = process.argv.includes("--save");
const FORCE = process.argv.includes("--force");
const TRAIN_SPLITS = new Set(["tune", "validate", "pool", "feedback"]); // feedback: real users' (--with-feedback)
const SETTINGS = [0.003, 0.01, 0.03].flatMap((lambda) => [0.25, 0.5].map((tau) => ({ lambda, tau })));
const FOLDS = 5;
const SEEDS = [11, 12, 13]; // cross-validation is repeated with each seed's folds and averaged: one split's loss is noisy
const db = { query: queryInParallel };
const WEIGHTS_FILE = path.resolve(import.meta.dirname, "../src/matching/weights.ts");

// A user's open jobs with their features and the caps their facts set, as one scoring run sees them, and their labels:
// a calibration profile's from labels.json, a real user's from what they did (--with-feedback).
interface Person {
  key: string;
  jobs: ScoredJob[];
  index: Map<string, number>; // job id to its place in jobs
  labels: LabelledJob[];
}

const vector = (job: ScoredJob) => {
  const features = featuresOf(job);
  return FEATURES.map((feature) => features[feature]);
};

// What a scoring run would ask the shortlist for, without embedding anything.
async function personOf(key: string, userId: string, formula: MatchFormula, now: Date): Promise<Omit<Person, "labels">> {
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
const training = (person: Person): LabelledJob[] => person.labels.filter((job) => TRAIN_SPLITS.has(job.split) && person.index.has(job.id));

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
    labelled: kept[i]!.map((job) => ({ job: person.index.get(job.id)!, label: job.label, weight: weightOf(job) * (job.weight ?? 1) })),
  }));
  const fitted = fitPairOrder(trainingPeople, { ...setting, top: base.minYours });
  return {
    ...base,
    intercept: fitted.intercept,
    weights: Object.fromEntries(FEATURES.map((feature, j) => [feature, fitted.coefficients[j]!])) as Record<Feature, number>,
  };
}

// The mean pair loss over the profiles with pairs among the labels keep accepts, and each one's: among their training
// labels, or the labels labelsOf gives (a holdout).
function evaluate(
  people: Person[],
  formula: MatchFormula,
  keep: (key: string, job: LabelledJob) => boolean,
  labelsOf: (person: Person) => LabelledJob[] = training,
) {
  const profiles: Record<string, number> = {};
  for (const person of people) {
    const labelled = labelsOf(person).filter((job) => keep(person.key, job));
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

// A throwaway user for each calibration profile, scored, as a Person with its labels; each one's id goes in created.
async function calibrationPeople(created: string[], live: MatchFormula, now: Date): Promise<Person[]> {
  const people: Person[] = [];
  for (const p of CALIBRATION_PROFILES) {
    const userId = await createUser(p);
    created.push(userId);
    // Confirming (createUser) embedded the profile and its role summaries, which loadFeatures compares each job with.
    const result = await scoreMatches(userId);
    if (result.errors.length > 0) throw new Error(`scoring ${p.key} failed: ${result.errors.join("; ")}`);
    people.push({ ...(await personOf(p.key, userId, live, now)), labels: LABELS.profiles[p.key]!.jobs });
  }
  if (generations() > 0) throw new Error(`retraining made ${generations()} Gemini generation requests`);
  return people;
}

// The setting with the lowest cross-validated loss; on a tie, the stronger penalty: the model nearer the plain
// logistic fit.
function bestSetting(cv: ReturnType<typeof crossValidate>): number {
  return SETTINGS.reduce((best, s, i) => {
    const [a, b] = [cv.settings[i]!.loss, cv.settings[best]!.loss];
    return a < b - 1e-12 || (Math.abs(a - b) <= 1e-12 && s.lambda > SETTINGS[best]!.lambda) ? i : best;
  }, 0);
}

function printCv(cv: ReturnType<typeof crossValidate>) {
  console.log(
    `\n${FOLDS}-fold cross-validated loss, mean of ${SEEDS.length} seeds (lower is better); the live model on the same held-out jobs ${cv.live.loss.toFixed(4)}`,
  );
  SETTINGS.forEach((s, i) =>
    console.log(`  lambda ${String(s.lambda).padEnd(6)} tau ${String(s.tau).padEnd(5)} ${cv.settings[i]!.loss.toFixed(4)}`),
  );
}

function printWeights(live: MatchFormula, model: MatchFormula, title = "new") {
  console.log(`\nweights            live       ${title}`);
  console.log(`  ${"intercept".padEnd(16)} ${live.intercept.toFixed(4).padStart(9)} ${model.intercept.toFixed(4).padStart(9)}`);
  for (const feature of FEATURES)
    console.log(`  ${feature.padEnd(16)} ${live.weights[feature].toFixed(4).padStart(9)} ${model.weights[feature].toFixed(4).padStart(9)}`);
}

async function retrain() {
  const now = new Date();
  const live = MATCH_FORMULA;
  const created: string[] = [];
  try {
    const people = await calibrationPeople(created, live, now);
    const labels = people.reduce((sum, person) => sum + training(person).length, 0);
    console.log(`${labels} training labels on open jobs (${[...TRAIN_SPLITS].join(", ")}), ${people.length} profiles`);

    const cv = crossValidate(people, live, SETTINGS);
    printCv(cv);
    const bestAt = bestSetting(cv);
    const best = SETTINGS[bestAt]!;
    const bestCv = cv.settings[bestAt]!;
    console.log(`\nbest: lambda ${best.lambda}, tau ${best.tau}`);
    for (const key of Object.keys(bestCv.profiles)) {
      const [n, l] = [bestCv.profiles[key]!, cv.live.profiles[key] ?? NaN];
      console.log(`  ${key.padEnd(30)} new ${n.toFixed(3)}  live ${l.toFixed(3)}${n > l + 0.03 ? "  (worse)" : ""}`);
    }

    const model = fit(people, () => true, best, live);
    const recorded = Object.entries(BASELINE.formulas).flatMap(([name, s]) => (s.test ? [`${name} ${s.test.loss.toFixed(4)}`] : []));
    if (recorded.length) console.log(`\nrecorded TEST losses (npm run calibrate): ${recorded.join(", ")}`);
    printWeights(live, model);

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

// --- retraining with real users' behaviour

// Refits the model as --retrain does, on the calibration labels and, beside them, what real users did with the jobs
// they were shown (user_job_feedback, turned into labels by feedbackLabels.ts): applied and kept is GOOD, counting more
// the further down Yours it was; taken back is BAD; seen in two sessions or more in the top 20 and never applied to is
// a weak BAD. Each real user with a confirmed profile is read as a Person the same way (personOf), never created,
// changed or deleted; jobs no longer open, or capped by a hard requirement, are left out, and so is a user without a
// GOOD and a BAD. Spam guards: accounts under a day old, bursts of applies, at most 25 labels a user.
// It trains on the calibration training labels and the oldest 80% of the feedback labels, cross-validated as --retrain
// is, then keeps every number within 20% of the live model's, and judges that model against the live one on two
// holdouts: the newest 20% of feedback, and the calibration TEST labels. With --save it's written to weights.ts as the
// next version only when it's no worse on both, and (as --retrain) its cross-validated loss isn't above the live
// model's: keeping every weight within 20% can by itself lower TEST's loss, so the holdouts alone could pass a model
// fitted on feedback that is wrong. It runs only once there are 300 applies and take-backs from 50 users
// since the live model was trained; otherwise it says so and stops.
//   npm run calibrate -- --with-feedback [--save]
async function loadFeedback(): Promise<FeedbackRow[]> {
  const { rows } = await db.query<FeedbackRow>(
    `select f.user_id, f.job_id, f.best_pos, f.seen_count, f.outcome, f.updated_at, u.created_at as account_created
     from user_job_feedback f join auth.users u on u.id = f.user_id`,
    [],
  );
  return rows;
}

const asLabelled = (label: FeedbackLabel, split: string): LabelledJob => ({
  id: label.jobId,
  title: "",
  company: "",
  label: label.label,
  split,
  weight: label.weight,
});

async function retrainWithFeedback() {
  const now = new Date();
  const live = MATCH_FORMULA;
  const rows = await loadFeedback();
  const since = new Date(`${MODEL.trained}T00:00:00Z`);
  const data = enoughData(rows, since);
  console.log(`${data.actions} applies and take-backs from ${data.users} users since version ${MODEL.version} (${MODEL.trained})`);
  if (!data.enough) {
    console.log(`not enough real feedback to retrain on yet: it needs ${MIN_ACTIONS} from ${MIN_USERS} users`);
    return;
  }

  // Real users with labels, read as scoring reads them; their usable labels, split by time.
  const users = userLabels(rows, now);
  const feedbackPeople: Omit<Person, "labels">[] = [];
  const kept: FeedbackLabel[] = [];
  for (const [userId, labels] of users) {
    const person = await personOf(userId, userId, live, now).catch(() => null); // no confirmed profile
    if (!person) continue;
    const usable = usableLabels(labels, (jobId) => {
      const at = person.index.get(jobId);
      return at !== undefined && person.jobs[at]!.cap >= MAX_SCORE;
    });
    if (usable.length === 0) continue;
    feedbackPeople.push(person);
    kept.push(...usable);
  }
  const { train, holdout } = splitByTime(kept);
  const splitOf = new Map([
    ...train.map((l) => [`${l.userId}|${l.jobId}`, "feedback"] as const),
    ...holdout.map((l) => [`${l.userId}|${l.jobId}`, "feedback-holdout"] as const),
  ]);
  const real: Person[] = feedbackPeople.map((person) => ({
    ...person,
    labels: kept.filter((l) => l.userId === person.key).map((l) => asLabelled(l, splitOf.get(`${l.userId}|${l.jobId}`)!)),
  }));
  console.log(
    `${kept.length} feedback labels from ${real.length} users (${train.length} to train on, the newest ${holdout.length} held out)`,
  );

  const created: string[] = [];
  try {
    const calibration = await calibrationPeople(created, live, now);
    const people = [...calibration, ...real];
    const calibrationLabels = calibration.reduce((sum, person) => sum + training(person).length, 0);
    console.log(`${calibrationLabels} calibration training labels on open jobs, ${calibration.length} profiles`);

    const cv = crossValidate(people, live, SETTINGS);
    printCv(cv);
    const bestAt = bestSetting(cv);
    const best = SETTINGS[bestAt]!;
    console.log(`\nbest: lambda ${best.lambda}, tau ${best.tau}`);
    const fitted = fit(people, () => true, best, live);
    const model = clampToLive(fitted, live);
    printWeights(live, model, "new (within 20%)");

    const all = () => true;
    const heldOut = (person: Person) => person.labels.filter((job) => job.split === "feedback-holdout" && person.index.has(job.id));
    const test = (person: Person) => person.labels.filter((job) => job.split === "test" && person.index.has(job.id));
    const holdouts = [
      { name: "newest 20% of feedback", next: evaluate(real, model, all, heldOut).loss, live: evaluate(real, live, all, heldOut).loss },
      { name: "calibration TEST", next: evaluate(calibration, model, all, test).loss, live: evaluate(calibration, live, all, test).loss },
    ];
    console.log("\nholdout pair loss    live      new");
    for (const h of holdouts) console.log(`  ${h.name.padEnd(24)} ${h.live.toFixed(4)}  ${h.next.toFixed(4)}`);

    // As --retrain: not when its cross-validated loss is above the live model's on the same held-out jobs.
    const gate = passesGate([...holdouts, { name: "cross-validated", next: cv.settings[bestAt]!.loss, live: cv.live.loss }]);
    if (!gate.pass) {
      console.log(`\nkept the live model: ${gate.reasons.join("; ")}`);
      return;
    }
    if (!SAVE) {
      console.log("\npasses both holdouts and cross-validation; not saved: run with --save to write it to weights.ts");
      return;
    }
    const version = MODEL.version + 1;
    const about =
      `refitted on ${calibrationLabels} calibration labels and ${train.length} labels from ${real.length} real users ` +
      `(${data.actions} applies and take-backs since version ${MODEL.version}), lambda ${best.lambda}, tau ${best.tau}, each number ` +
      `within 20% of version ${MODEL.version}'s; holdout pair loss ${holdouts.map((h) => `${h.name} ${h.next.toFixed(4)} against ${h.live.toFixed(4)}`).join(", ")}.`;
    writeFileSync(
      WEIGHTS_FILE,
      weightsFile({ version, trained: now.toISOString().slice(0, 10), intercept: model.intercept, weights: model.weights }, about),
    );
    console.log(`\nwrote version ${version} to ${WEIGHTS_FILE}: commit it, and each user's next scoring run uses it`);
  } finally {
    await deleteUsers(created);
  }
}

// --with-feedback refits the model on the labels and real users' behaviour, --retrain on the labels; anything else
// checks it.
(process.argv.includes("--with-feedback") ? retrainWithFeedback() : process.argv.includes("--retrain") ? retrain() : check())
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
