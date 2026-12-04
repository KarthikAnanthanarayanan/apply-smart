import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { supabase } from "../../database/client.js";
import { createProfileIfMissing } from "../../database/queries/profiles.js";
import { saveParsedProfile } from "../../database/queries/resumes.js";
import { geminiClient } from "../src/ai/llm/client/client.js";
import { databaseStore, deleteAccount } from "../src/account/deleteAccount.js";
import { listMatches } from "../src/matching/listMatches.js";
import { scoreMatches, scoringDeps } from "../src/matching/scoreMatches.js";
import type { Shortlist } from "../src/matching/shortlist.js";
import { confirmProfile, roleTitles } from "../src/resumes/confirmProfile.js";
import { ResumeProfileSchema } from "../src/resumes/profile.js";
import { queryInParallel } from "../src/shared/database.js";

// Reruns every calibration check against the jobs open now, without tuning anything: for each labelled profile in
// server/src/test-resumes/calibration it creates a throwaway user with that profile's parsed resume, scores them with
// the real scoring run and the match_formula setting, reads their Yours list through the matches API page by page,
// and judges the order against the frozen labels (labels.json) of the split asked for. Labelled jobs no longer open
// are left out. Each formula in baseline.json (the old formula as it ran before calibration, and any run recorded with
// --record) is shown beside it, and Q1 compares the live formula with the old one. Scoring embeds each profile and
// any new role title; a run that asks Gemini to generate anything fails. The users are deleted at the end.
//   npm run calibrate:check [-- --split validate,test] [--record <name>] [--out <file>] [profile key ...]
// Q1 (beats the old formula overall on test), Q8 and D1 must pass: the exit code is 1 when one doesn't. Every other
// check is reported only. The logic checks L1-L5 are unit tests (npm test).
const CALIBRATION_DIR = path.resolve(import.meta.dirname, "../src/test-resumes/calibration");

type Label = "GOOD" | "OKAY" | "BAD";
interface LabelledJob {
  id: string;
  title: string;
  company: string;
  label: Label;
  split: string;
}
interface Labels {
  profiles: Record<string, { level: string; roles: string[]; jobs: LabelledJob[] }>;
}
interface CalibrationProfile {
  key: string;
  label: string;
  roles: string[];
  level: string;
  profile: unknown;
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const splits = (option("--split") ?? "validate,test").split(",");
const record = option("--record");
const out =
  option("--out") ??
  path.resolve(import.meta.dirname, `../data/calibration/${new Date().toISOString().slice(0, 16).replace(/:/g, "")}.json`);
const LABELS = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "labels.json"), "utf8")) as Labels;
interface PairScores {
  goodOverBad: number;
  goodOverOkay: number;
  loss: number;
}
interface Baseline {
  about: string;
  measured: string;
  formulas: Record<string, Record<string, { loss: number; profiles: Record<string, PairScores> }>>;
}
const BASELINE_FILE = path.join(CALIBRATION_DIR, "baseline.json");
const BASELINE = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;
const PROFILES = (JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "profiles.json"), "utf8")) as CalibrationProfile[]).filter(
  (p) => args.length === 0 || args.includes(p.key),
);

let generated = 0;
const ai = geminiClient();
const generate = ai.models.generateContent.bind(ai.models);
ai.models.generateContent = (async (params: Parameters<typeof generate>[0]) => {
  generated++;
  return generate(params);
}) as typeof ai.models.generateContent;

const INF = Number.MAX_SAFE_INTEGER;
const MIN_YOURS = 250;
const SENIOR_TITLE = /\b(senior|snr|sr\.?|lead|leading|principal|staff|manager|head of|director|chief|supervisor)\b/i;
const VARIANT_WORDS =
  /\b(graduate|grad|junior|jnr|intern|internship|associate|entry|trainee|cadet|apprentice|full.?stack|front.?end|back.?end)\b/i;
const BANDS: [number, number][] = [
  [0, 20],
  [20, 50],
  [50, 100],
  [100, 150],
  [150, 250],
];

// Every open job's similarity to each role and to the profile, as the shortlist SQL works them out.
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
  filled: Set<string>; // jobs the minimum shortlist added
}

async function query<T>(run: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await run;
  if (error) throw new Error(error.message);
  return data as T;
}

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

async function rank(p: CalibrationProfile, userId: string): Promise<Ranked> {
  let shortlist: Shortlist | undefined;
  const result = await scoreMatches(userId, {
    ...scoringDeps,
    loadShortlist: async (shortlistArgs) => (shortlist = await scoringDeps.loadShortlist(shortlistArgs)),
  });
  if (result.errors.length > 0 || !shortlist) throw new Error(`scoring ${p.key} failed: ${result.errors.join("; ")}`);
  const routes = new Set(shortlist.jobs.map((job) => job.job_id));

  const yours: { id: string; score: number }[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await listMatches(userId, { view: "yours", limit: "100", ...(cursor ? { cursor } : {}) });
    if (!page.ok) throw new Error(`listing ${p.key}'s matches failed: ${page.reason}`);
    yours.push(...page.matches.map((match) => ({ id: match.jobId, score: match.matchScore })));
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  const roles = roleTitles(p.roles);
  const { rows } = await queryInParallel<{ id: string; title: string; t: (number | null)[]; r: number | null; facts: unknown }>(
    `select j.id, j.title,
            array[${roles.map((_, i) => `1 - (j.title_embedding <=> (select embedding from custom_titles where title = $${i + 2}))`).join(", ")}]::float8[] as t,
            1 - (j.content_embedding <=> (select profile_embedding from profiles where id = $1)) as r,
            j.raw_data->'facts' as facts
     from jobs j where j.title_embedding is not null`,
    [userId, ...roles],
  );
  const jobs = new Map(rows.map((row) => [row.id, row]));
  const best = roles.map((_, i) => Math.max(...rows.map((row) => row.t[i] ?? -1)));
  return {
    key: p.key,
    level: p.level,
    roles,
    jobs,
    best,
    yours,
    filled: new Set(yours.map((y) => y.id).filter((id) => !routes.has(id))),
  };
}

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

// The share of GOOD-BAD and GOOD-OKAY pairs whose GOOD ranks higher, and the loss calibration minimised: a job off the
// list ranks below every listed one, two off it or two with the same score tie (half right), and a wrong pair whose
// GOOD is off the list counts twice.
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

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return Number.isInteger(mid) ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[Math.floor(mid)]!;
};
const pct = (x: number) => `${Math.round(100 * x)}%`;

const MUST_PASS = new Set(["Q1", "Q8", "D1"]);
const CHECKS = ["Q1", "Q8", "D1", "R1", "R2", "R3", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q9", "D2", "D3", "D4", "D5"];

function checkSplit(ranked: Ranked[], split: string[]) {
  const fails: Record<string, string[]> = Object.fromEntries(CHECKS.map((c) => [c, []]));
  const profiles: Record<string, ProfileResult> = {};
  let newLoss = 0;
  for (const r of ranked) {
    const all = LABELS.profiles[r.key]!.jobs;
    const labelled = all.filter((job) => split.includes(job.split) && r.jobs.has(job.id));
    const label = new Map(labelled.map((job) => [job.id, job]));
    const name = (id: string) => `${r.jobs.get(id)?.title ?? id}${label.has(id) ? ` (${label.get(id)!.company})` : ""}`;
    const pos = positions(r.yours);
    const order = new Map(r.yours.map((y, i) => [y.id, i]));
    const score = new Map(r.yours.map((y) => [y.id, y.score]));
    const now = pairs(labelled, pos);
    newLoss += now.loss;
    const ids = r.yours.map((y) => y.id);
    const scores = r.yours.map((y) => y.score);
    const goods = labelled.filter((job) => job.label === "GOOD");
    const rankOf = (id: string) => order.get(id) ?? INF;

    // Q8, D1
    if (r.yours.length < Math.min(MIN_YOURS, r.jobs.size)) fails.Q8!.push(`${r.key}: Yours lists ${r.yours.length}`);
    const filledTop = ids.slice(0, 20).filter((id) => r.filled.has(id));
    if (filledTop.length) fails.Q8!.push(`${r.key}: jobs added for the minimum in the top 20: ${filledTop.map(name).join("; ")}`);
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
    const lowestStrong = Math.max(-1, ...ids.flatMap((id, i) => (!r.filled.has(id) && scores[i]! >= 40 ? [i] : [])));
    const weakHigh = ids.filter((id, i) => (r.filled.has(id) || scores[i]! < 40) && i < lowestStrong);
    if (weakHigh.length) fails.R3!.push(`${r.key}: ${weakHigh.length} added or under-40 jobs above a listed 40+ job`);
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
    // Q9: a job's role is the one its title is nearest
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

    profiles[r.key] = {
      yours: r.yours.length,
      filled: r.filled.size,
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
    };
  }
  newLoss /= ranked.length;
  const old = split.length === 1 ? BASELINE.formulas.old?.[split[0]!] : undefined;
  if (old && !(newLoss < old.loss)) fails.Q1!.push(`overall loss ${newLoss.toFixed(3)}, the old formula's ${old.loss.toFixed(3)}`);
  return { fails, profiles, loss: newLoss };
}

interface ProfileResult {
  yours: number;
  filled: number;
  labelled: number;
  pairs: PairScores;
  bands: { n: number; GOOD: number; OKAY: number; BAD: number }[];
  literalTop20: string;
  strongModerateWeak: number[];
  histogram: number[];
  medians: Record<Label, number | null>;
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
      `  ${key.padEnd(22)} Yours ${p.yours} (${p.filled} added) | GOOD>BAD ${pct(p.pairs.goodOverBad)} GOOD>OKAY ${pct(p.pairs.goodOverOkay)}` +
        (others.length ? ` (${others.join("; ")})` : "") +
        ` | 60+/40-59/<40 ${p.strongModerateWeak.join("/")} | top 20 ${p.literalTop20}`,
    );
    console.log(
      `  ${"".padEnd(22)} bands G/O/B ${p.bands.map((b) => `${b.GOOD}/${b.OKAY}/${b.BAD}`).join("  ")} | histogram ${p.histogram.join(" ")}`,
    );
  }
  for (const check of CHECKS) {
    const failed = result.fails[check]!;
    console.log(`${check} ${failed.length ? "FAIL" : "pass"}${MUST_PASS.has(check) ? " (must pass)" : ""}`);
    for (const line of failed) console.log(`    ${line}`);
  }
}

async function main() {
  mkdirSync(path.dirname(out), { recursive: true });
  const created: string[] = [];
  const ranked: Ranked[] = [];
  try {
    for (const p of PROFILES) {
      const userId = await createUser(p);
      created.push(userId);
      ranked.push(await rank(p, userId));
      console.log(`${p.key}: Yours lists ${ranked.at(-1)!.yours.length}`);
    }
    if (generated > 0) throw new Error(`the check made ${generated} Gemini generation requests`);
    const results: Record<string, ReturnType<typeof checkSplit>> = {};
    for (const split of splits) {
      results[split] = checkSplit(ranked, [split]);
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
    const store = databaseStore(async () => {});
    for (const id of created) await deleteAccount(id, store);
    console.log(`deleted ${created.length} calibration users`);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
