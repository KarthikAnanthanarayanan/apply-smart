import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { supabase } from "../../database/client.js";
import { createProfileIfMissing } from "../../database/queries/profiles.js";
import { saveParsedProfile } from "../../database/queries/resumes.js";
import { geminiClient } from "../src/ai/llm/client/client.js";
import { confirmProfile } from "../src/resumes/confirmProfile.js";
import { ResumeProfileSchema } from "../src/resumes/profile.js";

// What calibrate:check and matching:retrain share: the labelled calibration profiles (server/src/test-resumes/
// calibration), throwaway users made from them, and the pair loss each ordering is judged by.
export const CALIBRATION_DIR = path.resolve(import.meta.dirname, "../src/test-resumes/calibration");

export type Label = "GOOD" | "OKAY" | "BAD";
export interface LabelledJob {
  id: string;
  title: string;
  company: string;
  label: Label;
  split: string;
  category?: number; // the kind of case it is for its profile: an index of Labels.categories.names
}
interface Labels {
  profiles: Record<string, { level: string; roles: string[]; jobs: LabelledJob[] }>;
  categories: { names: string[]; yours: number[] }; // yours: each category's share of the jobs in v2's Yours lists
}
export interface CalibrationProfile {
  key: string;
  label: string;
  roles: string[];
  level: string;
  profile: unknown;
}
export interface PairScores {
  goodOverBad: number;
  goodOverOkay: number;
  loss: number;
}
export interface Baseline {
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

export const LABELS = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "labels.json"), "utf8")) as Labels;
export const CALIBRATION_PROFILES = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "profiles.json"), "utf8")) as CalibrationProfile[];
export const BASELINE_FILE = path.join(CALIBRATION_DIR, "baseline.json");

// The FINAL held-out labels (final.json), for one last check of a finished model only: never trained or tuned on.
export function finalLabels(): Labels["profiles"] {
  const final = JSON.parse(readFileSync(path.join(CALIBRATION_DIR, "final.json"), "utf8")) as Pick<Labels, "profiles">;
  return final.profiles;
}

const CATEGORY_WEIGHT_RANGE = [0.25, 4] as const;

// How much each training job counts: its category's share of Yours (Labels.categories.yours) over its share of these
// jobs, kept within CATEGORY_WEIGHT_RANGE, so training counts each kind of job about as often as Yours shows it. A job
// with no category counts 1.
export function categoryWeights(jobs: LabelledJob[]): (job: LabelledJob) => number {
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
export const BASELINE = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;

// Gemini text generation requests made since the script started: the checks may embed, never generate.
let generated = 0;
const ai = geminiClient();
const generate = ai.models.generateContent.bind(ai.models);
ai.models.generateContent = (async (params: Parameters<typeof generate>[0]) => {
  generated++;
  return generate(params);
}) as typeof ai.models.generateContent;
export const generations = () => generated;

async function query<T>(run: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await run;
  if (error) throw new Error(error.message);
  return data as T;
}

// A user with the profile's parsed resume, roles and level, confirmed as the profile page confirms one (which embeds
// the profile and any new role summary), without queueing a scoring run.
export async function createUser(p: CalibrationProfile): Promise<string> {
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
export async function deleteUsers(ids: string[], quiet = false): Promise<void> {
  for (const id of ids) {
    let { error } = await supabase.auth.admin.deleteUser(id);
    if (error && error.status !== 404) ({ error } = await supabase.auth.admin.deleteUser(id));
    if (error && error.status !== 404) throw new Error(`Could not delete user ${id}: ${error.message}`);
  }
  if (!quiet) console.log(`deleted ${ids.length} calibration users`);
}

export const INF = Number.MAX_SAFE_INTEGER;

// Positions in a list ordered by score, then job id descending as list_matches orders a run's matches; jobs with the
// same score share the first one's position.
export function positions(list: { id: string; score: number }[]): Map<string, number> {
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
export function pairs(labelled: LabelledJob[], pos: Map<string, number>): PairScores {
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
