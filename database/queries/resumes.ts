import { supabase } from "../client.js";
import { allPages } from "./pages.js";

const BUCKET = "resumes";

export type ParseStatus = "parsing" | "ready" | "failed";

export interface ResumeRow {
  id: string;
  user_id: string;
  file_path: string; // <user id>/<the name it was uploaded under> (server/src/resumes/fileName.ts), kept once the file is deleted
  file_hash: string;
  uploaded_at: string;
  parse_status: ParseStatus;
}

const COLUMNS = "id, user_id, file_path, file_hash, uploaded_at, parse_status";

// The user's newest upload, the one their profile comes from once it's parsed.
export async function loadLatestResume(userId: string): Promise<ResumeRow | null> {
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

export async function loadResume(id: string): Promise<ResumeRow | null> {
  const { data, error } = await supabase.from("resumes").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as ResumeRow | null;
}

// The user's uploads of this file (the same bytes), newest first: at most one that didn't fail, and any that did.
export async function loadUploads(userId: string, fileHash: string): Promise<ResumeRow[]> {
  const { data, error } = await supabase
    .from("resumes")
    .select(COLUMNS)
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .order("uploaded_at", { ascending: false });
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as ResumeRow[];
}

export async function loadLatestParsedProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("user_id", userId)
    .eq("parse_status", "ready")
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

export async function loadParsedProfile(resumeId: string): Promise<unknown> {
  const { data, error } = await supabase.from("resumes").select("gemini_profile").eq("id", resumeId).maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

// Adds the user's upload as a new resume, parsing (add_resume): added false when it's this file's row that's already
// there (two uploads of a file at once make one row), null when they've uploaded limit resumes in the last 24 hours.
export async function addResume(
  userId: string,
  filePath: string,
  fileHash: string,
  limit: number,
): Promise<{ row: ResumeRow; added: boolean } | null> {
  const { data, error } = await supabase.rpc("add_resume", {
    p_user_id: userId,
    p_file_path: filePath,
    p_file_hash: fileHash,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not save resume: ${error.message}`);
  const [saved] = data as (Omit<ResumeRow, "user_id" | "file_hash"> & { added: boolean })[];
  if (!saved) return null;
  const { added, ...row } = saved;
  return { row: { ...row, user_id: userId, file_hash: fileHash }, added };
}

export async function deleteResume(resumeId: string): Promise<void> {
  const { error } = await supabase.from("resumes").delete().eq("id", resumeId);
  if (error) throw new Error(`Could not delete resume: ${error.message}`);
}

// Deletes a parsed resume's file: only its parse is kept, and its path for the name. A newer upload of the same name,
// still parsing, uses the same file, which is then left for it.
export async function deleteResumeFile(resume: Pick<ResumeRow, "id" | "user_id" | "file_path">): Promise<void> {
  const { count, error } = await supabase
    .from("resumes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", resume.user_id)
    .eq("file_path", resume.file_path)
    .eq("parse_status", "parsing")
    .neq("id", resume.id);
  if (error) throw new Error(`Could not check resume file: ${error.message}`);
  if (count) return;
  const { error: storageError } = await supabase.storage.from(BUCKET).remove([resume.file_path]);
  if (storageError) throw new Error(`Could not delete resume file: ${storageError.message}`);
}

// The row's uploaded_at after the update, or null when the row is gone.
export async function updateResume(resumeId: string, update: Partial<ResumeRow>): Promise<string | null> {
  const { data, error } = await supabase.from("resumes").update(update).eq("id", resumeId).select("uploaded_at");
  if (error) throw new Error(`Could not update resume: ${error.message}`);
  return data.length === 0 ? null : (data[0]!.uploaded_at as string);
}

// False when the resume was deleted, or is no longer parsing.
export async function saveParsedProfile(resumeId: string, profile: unknown): Promise<boolean> {
  const { data, error } = await supabase
    .from("resumes")
    .update({
      gemini_profile: profile,
      parse_status: "ready",
    })
    .eq("id", resumeId)
    .eq("parse_status", "parsing")
    .select("id");
  if (error) throw new Error(`Could not save parsed resume: ${error.message}`);
  return data.length > 0;
}

// Why it failed is only logged: the user is asked to upload a resume again, whatever the reason.
export async function markResumeFailed(resumeId: string, reason: string): Promise<void> {
  console.log(`resume ${resumeId}: failed: ${reason}`);
  const { error } = await supabase
    .from("resumes")
    .update({ parse_status: "failed" })
    .eq("id", resumeId)
    .eq("parse_status", "parsing");
  if (error) throw new Error(`Could not mark resume failed: ${error.message}`);
}

// The resumes uploaded before this one go (retire_older_resumes): deleted, or for a day kept without their parse to
// count towards the day's uploads, and their files deleted. Only older ones, never every other one: one uploaded
// since may be parsing.
export async function deleteOlderResumes(keep: ResumeRow): Promise<void> {
  const { data, error } = await supabase.rpc("retire_older_resumes", { p_resume_id: keep.id });
  if (error) {
    console.error(`user ${keep.user_id}: deleting previous resumes failed: ${error.message}`);
    return;
  }
  const paths = (data as string[]).filter((path) => !path.endsWith("/")); // one uploaded without a name has no file
  if (paths.length === 0) return;
  const { error: storageError } = await supabase.storage.from(BUCKET).remove(paths);
  if (storageError) {
    console.error(`user ${keep.user_id}: deleting previous resume files failed: ${storageError.message}`);
  }
}

export async function uploadResumeFile(filePath: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await supabase.storage.from(BUCKET).upload(filePath, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store resume: ${error.message}`);
}

// The file's bytes, or null when there's no file at the path.
export async function downloadResumeFile(filePath: string): Promise<Uint8Array | null> {
  const { data: file, error } = await supabase.storage.from(BUCKET).download(filePath);
  if (error && (error as { statusCode?: string }).statusCode === "404") return null;
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  return new Uint8Array(await file.arrayBuffer());
}

// Deletes the resume files no parse is waiting for (unneeded_resume_files). How many it deleted.
export async function deleteUnneededResumeFiles(): Promise<number> {
  const paths = await allPages<string>("unneeded resume files", (from, to) => supabase.rpc("unneeded_resume_files").range(from, to));
  for (let start = 0; start < paths.length; start += 1000) {
    const { error } = await supabase.storage.from(BUCKET).remove(paths.slice(start, start + 1000));
    if (error) throw new Error(`Could not delete resume files: ${error.message}`);
  }
  return paths.length;
}
