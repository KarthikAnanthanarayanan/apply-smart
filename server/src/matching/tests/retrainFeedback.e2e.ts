import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import "../../../../database/env.js";
import pg from "pg";
import { supabase } from "../../../../database/client.js";
import { createProfileIfMissing } from "../../../../database/queries/profiles.js";
import { saveParsedProfile } from "../../../../database/queries/resumes.js";
import { confirmProfile } from "../../resumes/confirmProfile.js";
import { ResumeProfileSchema } from "../../resumes/profile.js";
import { MIN_ACTIONS, MIN_USERS } from "../feedbackLabels.js";
import { MODEL } from "../weights.js";

// npm run e2e:retrain (server/): retraining with real users' behaviour end to end, against the local database. It seeds
// MIN_USERS users, each a copy of a calibration profile (confirmed once per profile, so only embeddings are asked for),
// with feedback taken from that profile's frozen labels (never TEST's), then runs npm run calibrate -- --with-feedback:
// once with honest feedback (applies to GOOD jobs, take-backs of BAD ones), which must run to a verdict, and once with
// it turned upside down, which the gate must refuse to save. The seeded users are deleted at the end. Takes minutes.
const { DATABASE_URL, APP_ENV } = process.env;
if (APP_ENV && APP_ENV !== "local") throw new Error("the retraining e2e test runs against the local database only");

const CALIBRATION = new URL("../../test-resumes/calibration/", import.meta.url);
const WEIGHTS = new URL("../weights.ts", import.meta.url);
const profiles = JSON.parse(readFileSync(new URL("profiles.json", CALIBRATION), "utf8")) as {
  key: string;
  roles: string[];
  level: string;
  profile: unknown;
}[];
const labels = JSON.parse(readFileSync(new URL("labels.json", CALIBRATION), "utf8")) as {
  profiles: Record<string, { jobs: { id: string; label: string; split: string }[] }>;
};
const ACTIONS_EACH = MIN_ACTIONS / MIN_USERS; // 6: exactly the threshold

const run = promisify(execFile);
async function calibrate(...args: string[]): Promise<string> {
  const { stdout } = await run("npx", ["tsx", "scripts/calibrate.ts", "--with-feedback", ...args], {
    cwd: new URL("../../../", import.meta.url),
    env: { ...process.env, APP_ENV: "local" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

describe("retraining with real users' behaviour", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const users: string[] = []; // every user made here
  const clones: { id: string; key: string }[] = [];
  const weightsBefore = readFileSync(WEIGHTS, "utf8");

  // A user confirmed with the profile's parsed resume and roles, as the profile page confirms one.
  async function template(p: (typeof profiles)[number]): Promise<string> {
    const { data, error } = await supabase.auth.admin.createUser({ email: `e2e-retrain-${randomUUID()}@example.com`, email_confirm: true });
    if (error) throw error;
    const userId = data.user.id;
    users.push(userId);
    await createProfileIfMissing(userId);
    const parsed = ResumeProfileSchema.parse(p.profile);
    const { rows } = await client.query<{ id: string }>(
      "insert into resumes (user_id, file_path, file_hash) values ($1, $2, $3) returning id",
      [userId, `${userId}/e2e.txt`, randomUUID()],
    );
    if (!(await saveParsedProfile(rows[0]!.id, parsed))) throw new Error(`saving ${p.key}'s resume failed`);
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

  // A copy of the template's account two days old, with its profile, resume and roles.
  async function clone(from: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await client.query("insert into auth.users (id, email, created_at) values ($1, $2, now() - interval '2 days')", [
      id,
      `${id}@example.test`,
    ]);
    await client.query(
      `insert into profiles (id, level, education, experience, projects, profile_hash, profile_embedding)
       select $1, level, education, experience, projects, profile_hash, profile_embedding from profiles where id = $2`,
      [id, from],
    );
    await client.query(
      `insert into resumes (user_id, file_path, file_hash, gemini_profile, parse_status, file_name)
       select $1::uuid, $1::text || '/e2e.txt', gen_random_uuid()::text, gemini_profile, parse_status, file_name
       from resumes where user_id = $2`,
      [id, from],
    );
    await client.query(
      "insert into user_role_summaries (user_id, role_title, position, summary) select $1, role_title, position, summary from user_role_summaries where user_id = $2",
      [id, from],
    );
    return id;
  }

  // Each copy's feedback from its profile's labels: ACTIONS_EACH applies and take-backs, and a few jobs seen twice
  // near the top and passed over. Honest: applies to GOOD jobs; upside down: applies to BAD ones. A minute apart, since
  // the live model was trained.
  async function seedFeedback(upsideDown: boolean): Promise<void> {
    await client.query("delete from user_job_feedback where user_id = any ($1)", [users]);
    const labelled = Object.values(labels.profiles).flatMap((p) => p.jobs.map((job) => job.id));
    const open = new Set(
      (await client.query<{ id: string }>("select id from jobs where id = any ($1::uuid[])", [labelled])).rows.map((row) => row.id),
    );
    let minute = 0;
    const since = Date.parse(`${MODEL.trained}T00:30:00Z`);
    for (const [n, { id, key }] of clones.entries()) {
      const jobs = labels.profiles[key]!.jobs.filter((job) => job.split !== "test" && open.has(job.id));
      const pick = (label: string, count: number, skip: Set<string>) => {
        const of = jobs.filter((job) => job.label === label && !skip.has(job.id));
        return Array.from({ length: Math.min(count, of.length) }, (_, i) => of[(n * 3 + i) % of.length]!.id).filter(
          (jobId, i, all) => all.indexOf(jobId) === i,
        );
      };
      const [wanted, unwanted] = upsideDown ? ["BAD", "GOOD"] : ["GOOD", "BAD"];
      const used = new Set<string>();
      // Half applies and half take-backs, or more of one where a profile has few jobs of the other's label.
      let backs = pick(unwanted, ACTIONS_EACH / 2, used);
      backs.forEach((job) => used.add(job));
      const applies = pick(wanted, ACTIONS_EACH - backs.length, used);
      applies.forEach((job) => used.add(job));
      backs = [...backs, ...pick(unwanted, ACTIONS_EACH - backs.length - applies.length, used)];
      backs.forEach((job) => used.add(job));
      const passed = pick(unwanted, 4, used);
      const rows = [
        ...applies.map((job, i) => [job, ((n + i * 7) % 40) + 1, 0, 1]),
        ...backs.map((job, i) => [job, ((n + i * 5) % 20) + 1, 1, -1]),
        ...passed.map((job, i) => [job, ((n + i) % 20) + 1, 2, 0]),
      ];
      for (const [job, pos, seen, outcome] of rows)
        await client.query(
          `insert into user_job_feedback (user_id, job_id, best_pos, seen_count, outcome, updated_at)
           values ($1, $2, $3, $4, $5, $6)`,
          [id, job, pos, seen, outcome, new Date(since + minute++ * 60_000)],
        );
    }
    const { rows } = await client.query<{ actions: number }>(
      "select count(*)::int as actions from user_job_feedback where user_id = any ($1) and outcome <> 0",
      [users],
    );
    assert.ok(rows[0]!.actions >= MIN_ACTIONS, `seeded ${rows[0]!.actions} actions`);
  }

  before(async () => {
    await client.connect();
    const templates = new Map<string, string>();
    for (const p of profiles) templates.set(p.key, await template(p));
    for (let n = 0; n < MIN_USERS; n++) {
      const key = profiles[n % profiles.length]!.key;
      clones.push({ id: await clone(templates.get(key)!), key });
    }
  });

  after(async () => {
    writeFileSync(WEIGHTS, weightsBefore);
    await client.query("delete from auth.users where id = any ($1)", [users]);
    await client.end();
  });

  it("says there isn't enough data until the threshold is met", async () => {
    await client.query("delete from user_job_feedback where user_id = any ($1)", [users]);
    const out = await calibrate();
    assert.match(out, /not enough real feedback to retrain on yet/);
  });

  it("retrains on honest feedback and judges the model on both holdouts", { timeout: 60 * 60_000 }, async () => {
    await seedFeedback(false);
    const out = await calibrate();
    console.log(out.split("\n").slice(-30).join("\n"));
    assert.match(out, /feedback labels from \d+ users/);
    assert.match(out, /newest 20% of feedback\s+\d\.\d{4}\s+\d\.\d{4}/);
    assert.match(out, /calibration TEST\s+\d\.\d{4}\s+\d\.\d{4}/);
    assert.match(out, /passes both holdouts and cross-validation|kept the live model/);
    assert.equal(readFileSync(WEIGHTS, "utf8"), weightsBefore); // no --save
  });

  it("refuses to save a model trained on feedback turned upside down", { timeout: 60 * 60_000 }, async () => {
    await seedFeedback(true);
    const out = await calibrate("--save");
    console.log(out.split("\n").slice(-12).join("\n"));
    assert.match(out, /kept the live model: .*above the live model's/);
    assert.equal(readFileSync(WEIGHTS, "utf8"), weightsBefore);
  });
});
