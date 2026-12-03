import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { supabase } from "../database/client.js";
import { createProfileIfMissing } from "../database/queries/profiles.js";
import { saveParsedProfile } from "../database/queries/resumes.js";
import { geminiClient } from "../server/src/ai/llm/client/client.js";
import { studyStage } from "../server/src/ai/prompts/jobScoring.js";
import { readProfile } from "../server/src/resumes/parseResume.js";
import { confirmProfile } from "../server/src/resumes/confirmProfile.js";
import { groupByScoringKey, scoreMatches, scoringDeps, type Candidate } from "../server/src/matching/scoreMatches.js";
import { scoringKey } from "../server/src/matching/scoringKey.js";
import { selectCandidates } from "../server/src/matching/selectCandidates.js";
import { checkProblem, isCompleteSentence, MET_REQUIREMENT } from "../server/src/matching/noteRules.js";
import { scoringDescription } from "../server/src/jobs/ingest/adSections.js";
import { jobDescription } from "../server/src/jobs/ingest/jobDescription.js";
import { jobLocation } from "../server/src/jobs/location/jobLocation.js";
import { deleteAccount, databaseStore } from "../server/src/account/deleteAccount.js";

// Regrades the test personas in server/src/test-resumes/personas against the live jobs, as throwaway users: parses
// and confirms each resume, scores until every scoring key in their candidate pool is scored (a batch that times out
// or meets a busy Gemini is tried again on the next pass), and reports the Gemini requests each persona used. The users
// are deleted at the end.
//   npm run regrade [-- persona_key ...] [--cap <scoring requests>] [--out <file>]
// Results, with every card and its ad, go to server/data/regrade/ (or --out) for review.
const PERSONAS_DIR = path.resolve(import.meta.dirname, "../server/src/test-resumes/personas");
const CANDIDATE_LIMIT = 250; // scoring keys in a pool, as scoreMatches takes them
const MAX_PASSES = 4; // scoring runs to fill a pool before the persona is reported incomplete

interface Persona {
  key: string;
  label: string;
  roles: string[];
  level: string;
  city: string;
  state: string;
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const cap = Number(option("--cap") ?? Infinity);
const out =
  option("--out") ??
  path.resolve(import.meta.dirname, `../server/data/regrade/${new Date().toISOString().slice(0, 16).replace(/:/g, "")}.json`);
const personas = (JSON.parse(readFileSync(path.join(PERSONAS_DIR, "personas.json"), "utf8")) as Persona[]).filter(
  (p) => args.length === 0 || args.includes(p.key),
);

// Counts every Gemini generation request by phase ("<persona>:parse", "<persona>:score:2"), stopping scoring at the cap.
let phase = "setup";
let scoringRequests = 0;
const requests: Record<string, number> = {};
const ai = geminiClient();
const generate = ai.models.generateContent.bind(ai.models);
ai.models.generateContent = (async (params: Parameters<typeof generate>[0]) => {
  if (phase.includes(":score")) {
    if (scoringRequests >= cap) throw new Error(`the regrade's cap of ${cap} scoring requests is reached`);
    scoringRequests++;
  }
  requests[phase] = (requests[phase] ?? 0) + 1;
  return generate(params);
}) as typeof ai.models.generateContent;
const used = (prefix: string) => Object.entries(requests).reduce((sum, [name, count]) => (name.startsWith(prefix) ? sum + count : sum), 0);

async function query<T>(run: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await run;
  if (error) throw new Error(error.message);
  return data as T;
}

type MatchRow = { job_id: string; match_score: number; gemini_reasons: string[]; gemini_checks: string[] };
const matchRows = (userId: string) =>
  query<MatchRow[]>(
    supabase.from("job_matches").select("job_id, match_score, gemini_reasons, gemini_checks").eq("user_id", userId).order("job_id"),
  );

type JobRow = {
  id: string;
  title: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
  companies: { name: string; job_board: string };
};
async function jobsById(ids: string[]): Promise<Map<string, JobRow>> {
  const jobs = new Map<string, JobRow>();
  for (let start = 0; start < ids.length; start += 100) {
    const rows = await query<JobRow[]>(
      supabase
        .from("jobs")
        .select("id, title, city, state, remote, raw_data, companies(name, job_board)")
        .in("id", ids.slice(start, start + 100)),
    );
    for (const row of rows) jobs.set(row.id, row);
  }
  return jobs;
}

async function regrade(persona: Persona, created: string[]) {
  const { data, error } = await supabase.auth.admin.createUser({
    email: `regrade-${persona.key}-${randomUUID().slice(0, 8)}@example.com`,
    email_confirm: true,
  });
  if (error) throw error;
  const userId = data.user.id;
  created.push(userId);
  await createProfileIfMissing(userId);

  phase = `${persona.key}:parse`;
  const resume = await readProfile(`Resume:\n${readFileSync(path.join(PERSONAS_DIR, `${persona.key}.txt`), "utf8")}`);
  const resumeRow = await query<{ id: string }>(
    supabase
      .from("resumes")
      .insert({ user_id: userId, file_path: `${userId}/regrade.txt`, file_hash: randomUUID() })
      .select("id")
      .single(),
  );
  await saveParsedProfile(resumeRow.id, resume);
  phase = `${persona.key}:confirm`;
  const confirmed = await confirmProfile(async () => {}, userId, {
    wanted_roles: persona.roles,
    city: persona.city,
    state: persona.state,
    level: persona.level,
  });
  if (!confirmed.ok) throw new Error(`confirming ${persona.key} failed: ${confirmed.reason}`);

  // The first pass's candidates fix the pool; later passes only fill in its keys that weren't scored.
  const pool = new Map<string, Candidate[]>();
  const poolIds = new Set<string>();
  const firstPass = new Map<string, (Candidate & { similarity: number })[]>();
  const deps = {
    ...scoringDeps,
    loadTitleCandidates: async (...params: Parameters<typeof scoringDeps.loadTitleCandidates>) => {
      const found = (await scoringDeps.loadTitleCandidates(...params)) as (Candidate & { similarity: number })[];
      if (pool.size > 0) return found.filter((job) => poolIds.has(job.id));
      firstPass.set(params[1], found);
      return found;
    },
  };
  // The jobs the first pass picked from what its titles found, as scoreMatches picks them.
  const fixPool = () => {
    if (pool.size > 0) return;
    for (const [key, group] of groupByScoringKey(selectCandidates(firstPass, CANDIDATE_LIMIT).jobs, CANDIDATE_LIMIT)) {
      pool.set(key, group);
      for (const job of group) poolIds.add(job.id);
    }
  };
  const keyOf = new Map<string, string>();
  const scoredKeys = async () => {
    const rows = await matchRows(userId);
    return new Set(rows.map((row) => keyOf.get(row.job_id)).filter(Boolean));
  };

  const passes = [];
  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    phase = `${persona.key}:score:${pass}`;
    const result = await scoreMatches(userId, deps);
    fixPool();
    for (const [key, group] of pool) for (const job of group) keyOf.set(job.id, key);
    const scored = (await scoredKeys()).size;
    passes.push({ ...result, requests: used(phase), scoredKeys: scored });
    console.log(`${persona.label} pass ${pass}: ${JSON.stringify(result)}, ${used(phase)} requests, ${scored}/${pool.size} keys scored`);
    if (pool.size === 0 || scored >= pool.size || result.outcome === "generation used up" || scoringRequests >= cap) break;
  }
  const rows = await matchRows(userId);

  const jobs = await jobsById(rows.map((row) => row.job_id));
  const cards = rows.map((row) => {
    const job = jobs.get(row.job_id)!;
    return {
      id: row.job_id,
      key: keyOf.get(row.job_id) ?? scoringKey({ ...job, company_name: job.companies.name }),
      t: job.title,
      c: job.companies.name,
      l: jobLocation(job.city, job.state, job.remote),
      s: row.match_score,
      m: row.gemini_reasons,
      k: row.gemini_checks,
      src: job.companies.job_board,
      ad: `${job.title}\n${scoringDescription(job.raw_data)}`,
      full: jobDescription(job.raw_data, Infinity),
    };
  });
  const scoredKeyCount = new Set(cards.map((card) => card.key)).size;
  const notes = cards.flatMap((card) => [...card.m, ...card.k]);
  const summary = {
    postings: poolIds.size,
    keys: pool.size,
    scoredKeys: scoredKeyCount,
    cards: cards.length,
    complete: scoredKeyCount >= pool.size,
    requests: used(`${persona.key}:`),
    scoringRequests: used(`${persona.key}:score`),
    distinctScores: new Set(cards.map((card) => card.s)).size,
    fragments: notes.filter((note) => !isCompleteSentence(note)).length,
    checksTheyMeet: cards.flatMap((card) => card.k).filter((check) => checkProblem(check) === MET_REQUIREMENT).length,
    missingMatchOrCheck: cards.filter((card) => card.m.length === 0 || card.k.length === 0).length,
  };
  console.log(`${persona.label}: ${JSON.stringify(summary)}`);
  return {
    ...persona,
    resume,
    study: studyStage(resume.education),
    parseRequests: used(`${persona.key}:parse`),
    confirmRequests: used(`${persona.key}:confirm`),
    passes,
    summary,
    cards,
  };
}

async function main() {
  mkdirSync(path.dirname(out), { recursive: true });
  const results = [];
  const created: string[] = [];
  const failed: { key: string; reason: string; phase: string }[] = [];
  try {
    // A persona that fails (a parse Gemini never answers) is reported with its reason, and the rest still run.
    for (const persona of personas) {
      try {
        results.push(await regrade(persona, created));
      } catch (err) {
        console.error(`${persona.label} failed:`, err);
        failed.push({ key: persona.key, reason: String(err), phase });
        process.exitCode = 1;
      }
      writeFileSync(out, JSON.stringify({ requests, scoringRequests, personas: results, failed }, null, 1));
    }
  } finally {
    phase = "cleanup";
    const store = databaseStore(async () => {});
    for (const id of created) await deleteAccount(id, store);
    const left = await query<{ user_id: string }[]>(supabase.from("job_matches").select("user_id").in("user_id", created));
    console.log(`deleted ${created.length} users, ${left.length} matches left behind; requests ${JSON.stringify(requests)}`);
    writeFileSync(out, JSON.stringify({ requests, scoringRequests, personas: results, failed }, null, 1));
    console.log(`results in ${out}`);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
