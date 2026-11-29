import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { supabase } from "../queries/client.js";
import { buildScoringInstruction, buildScoringRequest, type CandidateContext } from "../prompts/jobScoring.js";
import { mapRolesToStandardTitles } from "../resumes/confirmProfile.js";
import { loadLatestResumeProfile } from "../resumes/uploadResume.js";
import { generateStructured } from "../services/gemini/structured.js";
import { jobDescription } from "../services/resume/jobDescription.js";
import { LEVELS } from "../services/resume/profile.js";

const CANDIDATE_LIMIT = 50; // jobs scored per run
const SCORING_BATCH_SIZE = 50; // jobs per Gemini request
const GEMINI_REQUEST_INTERVAL_MS = 1_000;

export interface Candidate {
  id: string;
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  raw_data: unknown;
}

export const ScoresSchema = z.array(
  z.object({
    job: z.number().int().min(0),
    score: z.number().int().min(0).max(100),
    matches: z.array(z.string()).max(3),
    checks: z.array(z.string()).max(3),
  }),
);

export interface MatchRow {
  user_id: string;
  job_id: string;
  match_score: number;
  gemini_reasons: string[];
  gemini_checks: string[];
  scored_at: string;
}

const ProfileSchema = z.object({
  wanted_roles: z.array(z.string()).min(1),
  city: z.string().nullable(),
  state: z.string(),
  level: z.enum(LEVELS),
});

// Scores the user's next candidate jobs and saves them to job_matches, which Realtime pushes to their feed.
// Returns every error hit; a batch that fails is left unscored and comes back as a candidate on the next run.
export async function scoreMatches(userId: string): Promise<string[]> {
  const errors: string[] = [];

  const { data: profileRow, error: profileError } = await supabase
    .from("profiles")
    .select("wanted_roles, city, state, level")
    .eq("id", userId)
    .maybeSingle();
  if (profileError) return [`loading profile failed: ${profileError.message}`];
  const profile = ProfileSchema.safeParse(profileRow);
  if (!profile.success) return [`user ${userId} has no confirmed profile, nothing scored`];

  const resume = await loadLatestResumeProfile(userId);
  if (!resume) return [`user ${userId} has no parsed resume, nothing scored`];

  // Confirming the profile already saved any new roles to title_synonyms, so this is normally a lookup only.
  const mapping = await mapRolesToStandardTitles(profile.data.wanted_roles, errors);
  const standardTitleIds = [...new Set([...mapping.values()].flat())];
  if (standardTitleIds.length === 0) return [...errors, `user ${userId}: no wanted role has a standard title`];

  const { data: candidates, error: candidateError } = await supabase.rpc("match_candidates", {
    p_user_id: userId,
    p_standard_title_ids: standardTitleIds,
    p_state: profile.data.state,
    p_limit: CANDIDATE_LIMIT,
  });
  if (candidateError) return [...errors, `loading candidates failed: ${candidateError.message}`];
  const jobs = candidates as Candidate[];
  console.log(`user ${userId}: scoring ${jobs.length} candidate jobs`);
  if (jobs.length === 0) return errors;

  const instruction = buildScoringInstruction({
    resume,
    wantedRoles: profile.data.wanted_roles,
    level: profile.data.level,
    city: profile.data.city,
    state: profile.data.state,
  } satisfies CandidateContext);

  for (let start = 0; start < jobs.length; start += SCORING_BATCH_SIZE) {
    const batch = jobs.slice(start, start + SCORING_BATCH_SIZE);
    if (start > 0) await sleep(GEMINI_REQUEST_INTERVAL_MS);
    try {
      const scores = await generateStructured(ScoresSchema, instruction, buildScoringRequest(batch.map(toScoringJob)));
      const rows = toMatchRows(userId, batch, scores, new Date().toISOString());
      const { error } = await supabase.from("job_matches").upsert(rows, { onConflict: "user_id,job_id" });
      if (error) errors.push(`saving matches failed: ${error.message}`);
    } catch (err) {
      errors.push(`scoring batch ${start / SCORING_BATCH_SIZE + 1}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return errors;
}

function toScoringJob(job: Candidate) {
  const place = [job.city, job.state].filter(Boolean).join(", ");
  return {
    title: job.title,
    company: job.company_name,
    location: job.remote ? `Remote${place ? `, ${place}` : ""}` : place || "Australia",
    description: jobDescription(job.raw_data),
  };
}

// Gemini's scores as job_matches rows. Answers for job numbers outside the batch, and repeats, are dropped;
// jobs Gemini skipped get no row and are scored on a later run.
export function toMatchRows(
  userId: string,
  batch: Pick<Candidate, "id">[],
  scores: z.infer<typeof ScoresSchema>,
  scoredAt: string,
): MatchRow[] {
  const rows = new Map<string, MatchRow>();
  for (const score of scores) {
    const job = batch[score.job];
    if (!job || rows.has(job.id)) continue;
    rows.set(job.id, {
      user_id: userId,
      job_id: job.id,
      match_score: score.score,
      gemini_reasons: score.matches.map((reason) => reason.trim()).filter(Boolean),
      gemini_checks: score.checks.map((check) => check.trim()).filter(Boolean),
      scored_at: scoredAt,
    });
  }
  return [...rows.values()];
}
