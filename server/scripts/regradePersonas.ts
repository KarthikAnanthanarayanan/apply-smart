import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { supabase } from "../../database/client.js";
import { createProfileIfMissing } from "../../database/queries/profiles.js";
import { saveParsedProfile } from "../../database/queries/resumes.js";
import { geminiClient } from "../src/ai/llm/client/client.js";
import { readProfile } from "../src/resumes/parseResume.js";
import { confirmProfile } from "../src/resumes/confirmProfile.js";
import { scoreMatches } from "../src/matching/scoreMatches.js";
import { listMatches } from "../src/matching/listMatches.js";

// Deletes the throwaway persona users (their profiles, resumes and matches go with them).
async function deleteUsers(ids: string[]): Promise<void> {
  for (const id of ids) {
    let { error } = await supabase.auth.admin.deleteUser(id);
    if (error && error.status !== 404) ({ error } = await supabase.auth.admin.deleteUser(id));
    if (error && error.status !== 404) throw new Error(`Could not delete user ${id}: ${error.message}`);
  }
}

// Regrades the test personas in server/src/test-resumes/personas against the live jobs, as throwaway users: parses
// and confirms each resume, runs scoring once, and prints the persona's best matches with their scores.
// Parsing is the only Gemini generation request and confirming embeds the profile and any new role summary; scoring
// calls no AI, so a scoring run that sends Gemini any request fails the regrade. The users are deleted at the end.
//   npm run regrade [-- persona_key ...] [--top <matches shown>] [--out <file>]
// Results, with every persona's top matches, go to server/data/regrade/ (or --out) for review.
const PERSONAS_DIR = path.resolve(import.meta.dirname, "../src/test-resumes/personas");

interface Persona {
  key: string;
  label: string;
  roles: string[];
  level: string;
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const top = Number(option("--top") ?? 15);
const out =
  option("--out") ?? path.resolve(import.meta.dirname, `../data/regrade/${new Date().toISOString().slice(0, 16).replace(/:/g, "")}.json`);
const personas = (JSON.parse(readFileSync(path.join(PERSONAS_DIR, "personas.json"), "utf8")) as Persona[]).filter(
  (p) => args.length === 0 || args.includes(p.key),
);

// Counts Gemini requests by kind and phase ("generate cs_student:parse", "embed cs_student:score").
let phase = "setup";
const requests: Record<string, number> = {};
const ai = geminiClient();
const count = (kind: string) => (requests[`${kind} ${phase}`] = (requests[`${kind} ${phase}`] ?? 0) + 1);
const generate = ai.models.generateContent.bind(ai.models);
ai.models.generateContent = (async (params: Parameters<typeof generate>[0]) => {
  count("generate");
  return generate(params);
}) as typeof ai.models.generateContent;
const embed = ai.models.embedContent.bind(ai.models);
ai.models.embedContent = (async (params: Parameters<typeof embed>[0]) => {
  count("embed");
  return embed(params);
}) as typeof ai.models.embedContent;
const used = (kind: string, persona: string, step: string) => requests[`${kind} ${persona}:${step}`] ?? 0;

async function query<T>(run: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await run;
  if (error) throw new Error(error.message);
  return data as T;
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
  const confirmed = await confirmProfile({ queue: async () => {}, lastRunFailed: async () => false }, userId, {
    wanted_roles: persona.roles,
    level: persona.level,
  });
  if (!confirmed.ok) throw new Error(`confirming ${persona.key} failed: ${confirmed.reason}`);

  phase = `${persona.key}:score`;
  const started = Date.now();
  const result = await scoreMatches(userId);
  const seconds = (Date.now() - started) / 1000;
  const sent = used("generate", persona.key, "score") + used("embed", persona.key, "score");
  if (sent > 0) throw new Error(`scoring ${persona.key} sent Gemini ${sent} requests`);

  const page = await listMatches(userId, { view: "yours", limit: String(Math.min(top, 100)) });
  if (!page.ok) throw new Error(`listing ${persona.key}'s matches failed: ${page.reason}`);
  const matches = page.matches.map((match) => ({
    score: match.matchScore,
    title: match.title,
    company: match.company,
    location: match.location,
    matchedTitle: match.matchedTitle,
    jobId: match.jobId,
  }));
  console.log(
    `\n${persona.label} (${persona.roles.join(", ")}; ${persona.level}): ${result.outcome}, ${result.stats?.yours ?? 0} in Yours ` +
      `in ${seconds.toFixed(1)}s, ${used("embed", persona.key, "confirm")} embedding requests on confirming` +
      (result.errors.length > 0 ? `, errors: ${result.errors.join("; ")}` : ""),
  );
  for (const match of matches)
    console.log(
      `  ${String(match.score).padStart(3)}  ${match.title} — ${match.company ?? "?"}${match.location ? `, ${match.location}` : ""}` +
        (match.matchedTitle ? `  (${match.matchedTitle})` : ""),
    );
  return { ...persona, resume, result, seconds, counts: page.counts, matches };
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
      writeFileSync(out, JSON.stringify({ requests, personas: results, failed }, null, 1));
    }
  } finally {
    phase = "cleanup";
    await deleteUsers(created);
    const left = await query<{ user_id: string }[]>(supabase.from("job_matches").select("user_id").in("user_id", created));
    console.log(`\ndeleted ${created.length} users, ${left.length} matches left behind; requests ${JSON.stringify(requests)}`);
    writeFileSync(out, JSON.stringify({ requests, personas: results, failed }, null, 1));
    console.log(`results in ${out}`);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
