import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { supabase } from "../database/queries/client.js";
import { lookupStandardSynonyms } from "../database/queries/titleSynonyms.js";
import { confirmProfile, scoringKey } from "../server/src/resumes/confirmProfile.js";
import { loadResumeStatus, type ResumeStatus } from "../server/src/resumes/resumes.js";
import { uploadResume } from "../server/src/resumes/uploadResume.js";
import { SCORE_MATCHES, startBoss, type PgBoss } from "../server/src/worker/queues.js";

// Runs the resume flow through the real queues, so the worker (npm run worker) has to be running:
//   npm run resume:try -- <userId> <file> [state]
// upload -> wait for parse-resume -> confirm with the suggested roles -> wait for score-matches -> top 10 matches.
// userId must be a Supabase auth user. Keep resume files in server/test-resumes/, which git ignores.
const POLL_MS = 1_000;
const PARSE_TIMEOUT_MS = 5 * 60_000;
const SCORING_TIMEOUT_MS = 15 * 60_000;
const TOP_MATCHES = 10;

async function main(): Promise<void> {
  const [userId, file, state] = process.argv.slice(2);
  if (!userId || !file)
    throw new Error("Usage: npm run resume:try -- <userId> <file> [state]");
  const bytes = new Uint8Array(await readFile(file));

  const boss = await startBoss();
  try {
    await run(boss, userId, bytes, state);
  } finally {
    await boss.stop({ graceful: true });
  }
}

async function run(boss: PgBoss, userId: string, bytes: Uint8Array, state: string | undefined): Promise<void> {
  const uploaded = await step("upload", () => uploadResume(boss, userId, bytes));
  console.log(uploaded);
  if (!uploaded.ok) return fail(uploaded.reason);

  const parsed = await step("parse", () => waitForParse(userId, uploaded.resumeId));
  if (parsed.status !== "ready" || !parsed.profile)
    return fail(`parse ${parsed.status}: ${parsed.error}`);
  const { profile } = parsed;
  console.log(JSON.stringify(profile, null, 2));

  const input = {
    wanted_roles: profile.suggested_roles,
    city: profile.city,
    state: state ?? profile.state,
    level: profile.level,
  };
  if (!input.state) return fail("The resume has no state, pass one: npm run resume:try -- <userId> <file> <state>");
  const confirmedAt = new Date();
  const confirmed = await step("confirm", () => confirmProfile(boss, userId, input));
  console.log({ input, ...confirmed });
  if (!confirmed.ok) return fail(confirmed.reason);
  await printMappedRoles(input.wanted_roles);

  const scoring = await step("scoring", () => waitForScoring(boss, userId, confirmedAt));
  if (!scoring) return fail("No scoring run was queued: none of the roles has a standard title");
  console.log(`${SCORE_MATCHES} ${scoring.id}: ${scoring.state}, priority ${scoring.priority}`);
  await printTopMatches(userId);
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  console.log(`\n== ${name}`);
  try {
    return await fn();
  } finally {
    console.log(`== ${name} took ${((performance.now() - start) / 1000).toFixed(1)}s`);
  }
}

async function waitForParse(userId: string, resumeId: string): Promise<ResumeStatus> {
  const deadline = Date.now() + PARSE_TIMEOUT_MS;
  for (;;) {
    const status = await loadResumeStatus(userId);
    if (!status || status.resumeId !== resumeId)
      throw new Error(`Resume ${resumeId} is no longer the newest upload`);
    if (status.status !== "parsing") return status;
    if (Date.now() > deadline)
      throw new Error("Still parsing after 5 minutes. Is the worker running (npm run worker)?");
    await sleep(POLL_MS);
  }
}

interface ScoringJob {
  id: string;
  state: string;
  priority: number;
}

// The user's newest score-matches message created since confirming, once it has finished.
async function waitForScoring(boss: PgBoss, userId: string, since: Date): Promise<ScoringJob | null> {
  const deadline = Date.now() + SCORING_TIMEOUT_MS;
  for (;;) {
    const { rows } = await boss.getDb().executeSql(
      `select id, state, priority from pgboss.job
       where name = $1 and singleton_key = $2 and created_on >= $3
       order by created_on desc limit 1`,
      [SCORE_MATCHES, scoringKey(userId), since.toISOString()],
    );
    const job = rows[0] as ScoringJob | undefined;
    if (!job) return null;
    if (["completed", "failed", "cancelled"].includes(job.state)) return job;
    if (Date.now() > deadline) throw new Error(`Scoring still ${job.state} after 15 minutes`);
    await sleep(POLL_MS);
  }
}

async function printMappedRoles(roles: string[]): Promise<void> {
  const mapping = await lookupStandardSynonyms(roles.map((role) => role.trim().toLowerCase()));
  const ids = [...new Set([...mapping.values()].flat())];
  const { data, error } = await supabase.from("standard_titles").select("id, name").in("id", ids);
  if (error) throw new Error(`Could not load standard titles: ${error.message}`);
  const names = new Map(data.map((row) => [row.id as string, row.name as string]));
  console.log("\nMapped roles:");
  for (const role of roles) {
    const standard = mapping.get(role.trim().toLowerCase()) ?? [];
    console.log(`  ${role} -> ${standard.map((id) => names.get(id)).join(", ") || "(unmapped)"}`);
  }
}

interface MatchRow {
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  jobs: { title: string; city: string | null; state: string | null; remote: boolean; companies: { name: string } };
}

async function printTopMatches(userId: string): Promise<void> {
  const { data, error } = await supabase
    .from("job_matches")
    .select("match_score, gemini_reasons, gemini_checks, jobs(title, city, state, remote, companies(name))")
    .eq("user_id", userId)
    .order("match_score", { ascending: false })
    .limit(TOP_MATCHES);
  if (error) throw new Error(`Could not load matches: ${error.message}`);
  const { count } = await supabase
    .from("job_matches")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId);
  console.log(`\nTop ${data.length} of ${count ?? "?"} matches:`);
  for (const [i, match] of (data as unknown as MatchRow[]).entries()) {
    const { jobs: job } = match;
    const place = [job.remote ? "Remote" : null, job.city, job.state].filter(Boolean).join(", ");
    console.log(`${i + 1}. [${match.match_score}] ${job.title} at ${job.companies.name} (${place})`);
    for (const reason of match.gemini_reasons) console.log(`     + ${reason}`);
    for (const check of match.gemini_checks) console.log(`     ? ${check}`);
  }
}

function fail(reason: string): void {
  console.error(`\nStopped: ${reason}`);
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
