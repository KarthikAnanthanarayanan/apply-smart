import type { PgBoss } from "pg-boss";
import { supabase } from "../../../database/queries/client.js";
import {
  ResumeProfileSchema,
  type ResumeProfile,
} from "../services/resume/profile.js";
import { PARSE_RESUME } from "../worker/queues.js";

export const BUCKET = "resumes";

export type ParseStatus = "parsing" | "ready" | "failed";

export interface ResumeRow {
  id: string;
  user_id: string;
  file_path: string;
  file_hash: string;
  uploaded_at: string;
  parse_status: ParseStatus;
  parse_error: string | null;
}

const COLUMNS = "id, user_id, file_path, file_hash, uploaded_at, parse_status, parse_error";

export interface ParseResumeData {
  userId: string;
  resumeId: string;
}

// A user has at most one parse running and one waiting. When both are taken the message is dropped, and the parse
// that runs next re-queues the newest upload (see parseResume).
export async function queueResumeParse(
  boss: PgBoss,
  data: ParseResumeData,
): Promise<void> {
  await boss.send(PARSE_RESUME, data, { singletonKey: `user:${data.userId}` });
}

// The user's newest upload, the one their profile comes from once it's parsed.
export async function loadLatestResume(
  userId: string,
): Promise<ResumeRow | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select(COLUMNS)
    .eq("user_id", userId)
    .order("uploaded_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data as ResumeRow | null;
}

export async function loadResume(
  match: { id: string } | { user_id: string; file_hash: string },
): Promise<ResumeRow | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select(COLUMNS)
    .match(match)
    .maybeSingle();
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as ResumeRow | null;
}

export interface ResumeStatus {
  resumeId: string;
  status: ParseStatus;
  error: string | null;
  profile: ResumeProfile | null;
}

// What the frontend polls after an upload: the newest upload's status, with the profile once it's ready.
export async function loadResumeStatus(
  userId: string,
): Promise<ResumeStatus | null> {
  const latest = await loadLatestResume(userId);
  if (!latest) return null;
  const profile =
    latest.parse_status === "ready" ? await loadParsedProfile(latest.id) : null;
  return {
    resumeId: latest.id,
    status: latest.parse_status,
    error: latest.parse_error,
    profile,
  };
}

// The newest parsed resume. While a newer upload is still parsing, or failed, this is the one before it.
export async function loadLatestResumeProfile(
  userId: string,
): Promise<ResumeProfile | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("user_id", userId)
    .eq("parse_status", "ready")
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  if (!data) return null;
  const parsed = ResumeProfileSchema.safeParse(data.gemini_profile);
  return parsed.success ? parsed.data : null;
}

async function loadParsedProfile(resumeId: string): Promise<ResumeProfile | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("id", resumeId)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  const parsed = ResumeProfileSchema.safeParse(data?.gemini_profile);
  return parsed.success ? parsed.data : null;
}

// Deletes the user's resumes uploaded before keep, and their files. Only called once keep is parsed and saved, so a
// failed upload leaves the previous resume in place. Newer uploads still parsing are kept.
export async function deleteOlderResumes(keep: ResumeRow): Promise<void> {
  const { data, error } = await supabase
    .from("resumes")
    .delete()
    .eq("user_id", keep.user_id)
    .neq("id", keep.id)
    .lt("uploaded_at", keep.uploaded_at)
    .select("file_path");
  if (error) {
    console.error(
      `user ${keep.user_id}: deleting previous resumes failed: ${error.message}`,
    );
    return;
  }
  const paths = data.map((row) => row.file_path as string);
  if (paths.length === 0) return;
  const { error: storageError } = await supabase.storage
    .from(BUCKET)
    .remove(paths);
  if (storageError) {
    console.error(
      `user ${keep.user_id}: deleting previous resume files failed: ${storageError.message}`,
    );
  }
}
