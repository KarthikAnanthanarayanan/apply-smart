import { supabase } from "../client.js";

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

const COLUMNS =
  "id, user_id, file_path, file_hash, uploaded_at, parse_status, parse_error";
const LIST_PAGE_SIZE = 100;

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
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("id", resumeId)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

export async function insertResume(
  userId: string,
  filePath: string,
  fileHash: string,
): Promise<void> {
  const { error } = await supabase
    .from("resumes")
    .upsert(
      { user_id: userId, file_path: filePath, file_hash: fileHash },
      { onConflict: "user_id,file_hash", ignoreDuplicates: true },
    );
  if (error) throw new Error(`Could not save resume: ${error.message}`);
}

// The row's uploaded_at after the update, or null when the row is gone.
export async function updateResume(
  resumeId: string,
  update: Partial<ResumeRow>,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("resumes")
    .update(update)
    .eq("id", resumeId)
    .select("uploaded_at");
  if (error) throw new Error(`Could not update resume: ${error.message}`);
  return data.length === 0 ? null : (data[0]!.uploaded_at as string);
}

// False when the resume was deleted, or is no longer parsing.
export async function saveParsedProfile(
  resumeId: string,
  profile: unknown,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("resumes")
    .update({
      gemini_profile: profile,
      parse_status: "ready",
      parse_error: null,
    })
    .eq("id", resumeId)
    .eq("parse_status", "parsing")
    .select("id");
  if (error) throw new Error(`Could not save parsed resume: ${error.message}`);
  return data.length > 0;
}

export async function markResumeFailed(
  resumeId: string,
  reason: string,
): Promise<void> {
  const { error } = await supabase
    .from("resumes")
    .update({ parse_status: "failed", parse_error: reason })
    .eq("id", resumeId)
    .eq("parse_status", "parsing");
  if (error) throw new Error(`Could not mark resume failed: ${error.message}`);
}

// Delete older ones NOT all the ones except for this (as there could be concurrent race conditions where we accidentally delete B)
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

export async function uploadResumeFile(
  filePath: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(filePath, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store resume: ${error.message}`);
}

export async function downloadResumeFile(filePath: string): Promise<Uint8Array> {
  const { data: file, error } = await supabase.storage
    .from(BUCKET)
    .download(filePath);
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  return new Uint8Array(await file.arrayBuffer());
}

// The files the user's resumes point at, and anything else in their folder so we can delete them
export async function listResumeFiles(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("resumes")
    .select("file_path")
    .eq("user_id", userId);
  if (error) throw new Error(`Could not load resumes: ${error.message}`);
  const paths = new Set(data.map((row) => row.file_path as string));
  for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
    const { data: files, error: listError } = await supabase.storage
      .from(BUCKET)
      .list(userId, { limit: LIST_PAGE_SIZE, offset });
    if (listError)
      throw new Error(`Could not list resume files: ${listError.message}`);
    for (const file of files) paths.add(`${userId}/${file.name}`);
    if (files.length < LIST_PAGE_SIZE) break;
  }
  return [...paths];
}

export async function removeResumeFiles(paths: string[]): Promise<void> {
  const { error } = await supabase.storage.from(BUCKET).remove(paths);
  if (error)
    throw new Error(`Could not delete resume files: ${error.message}`);
}
