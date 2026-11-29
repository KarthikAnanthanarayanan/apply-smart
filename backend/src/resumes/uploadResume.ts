import { createHash } from "node:crypto";
import { supabase } from "../queries/client.js";
import { RESUME_PARSING_INSTRUCTION } from "../prompts/resumeParsing.js";
import { generateStructured } from "../services/gemini/structured.js";
import { detectFormat, extractText } from "../services/resume/extractText.js";
import { ResumeProfileSchema, type ResumeProfile } from "../services/resume/profile.js";

const BUCKET = "resumes";
const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit
const MIN_TEXT_CHARS = 200; // less than this is a scanned or image-only resume
const MAX_TEXT_CHARS = 30_000; // about 10 pages, keeps one Gemini request small

export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";

export type UploadResult =
  | { ok: true; resumeId: string; profile: ResumeProfile; alreadyUploaded: boolean }
  | { ok: false; reason: string };

// Stores the user's resume and returns Gemini's suggested profile for the confirm page. Each user keeps one resume:
// once a new one is parsed and saved, the earlier ones are deleted. Uploading the current file again returns the
// profile saved for it, without asking Gemini again.
export async function uploadResume(userId: string, bytes: Uint8Array): Promise<UploadResult> {
  if (bytes.byteLength === 0) return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, reason: "The file is larger than 10 MB." };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const existing = await findResume(userId, fileHash);
  if (existing?.gemini_profile) {
    const saved = ResumeProfileSchema.safeParse(existing.gemini_profile);
    if (saved.success) {
      await deleteOtherResumes(userId, existing.id);
      return { ok: true, resumeId: existing.id, profile: saved.data, alreadyUploaded: true };
    }
  }

  let text: string;
  try {
    text = await extractText(bytes, format);
  } catch (err) {
    return { ok: false, reason: `The file couldn't be read: ${errorMessage(err)}` };
  }
  if (text.length < MIN_TEXT_CHARS) {
    return { ok: false, reason: "No text was found in the file. Upload a resume with selectable text, not a scan." };
  }

  // resumes.user_id references profiles, so the profile row has to exist before the resume does.
  const { error: profileError } = await supabase
    .from("profiles")
    .upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (profileError) throw new Error(`Could not create profile: ${profileError.message}`);

  // A file whose earlier parse failed is already stored, so only the parse is retried.
  let resumeId = existing?.id;
  if (!resumeId) {
    const filePath = `${userId}/${fileHash}.${format.extension}`;
    const { error: storageError } = await supabase.storage
      .from(BUCKET)
      .upload(filePath, bytes, { contentType: format.mime, upsert: true });
    if (storageError) throw new Error(`Could not store resume: ${storageError.message}`);
    resumeId = await insertResume(userId, filePath, fileHash);
  }

  const profile = await generateStructured(
    ResumeProfileSchema,
    RESUME_PARSING_INSTRUCTION,
    `Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`,
  );
  const { data: saved, error: saveError } = await supabase
    .from("resumes")
    .update({ gemini_profile: profile })
    .eq("id", resumeId)
    .select("id");
  if (saveError) throw new Error(`Could not save parsed resume: ${saveError.message}`);
  // Another upload by the same user finished first and deleted this one; deleting "the others" now would delete
  // the resume that upload saved.
  if (saved.length === 0) throw new Error("This resume was replaced by another upload while it was being read");

  // Only now that the new resume is parsed and saved, so a failed upload leaves the previous resume in place.
  await deleteOtherResumes(userId, resumeId);
  return { ok: true, resumeId, profile, alreadyUploaded: false };
}

// The user's parsed resume, which scoring compares jobs against. An upload whose parse failed has no profile and
// is skipped, so the previous resume is used until the new one is parsed.
export async function loadLatestResumeProfile(userId: string): Promise<ResumeProfile | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("user_id", userId)
    .not("gemini_profile", "is", null)
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  if (!data) return null;
  const parsed = ResumeProfileSchema.safeParse(data.gemini_profile);
  return parsed.success ? parsed.data : null;
}

// Deletes the user's resumes other than keepId, rows first and then their files, so no row is left pointing at a
// deleted file. The new resume is already saved, so a failure here is logged rather than failing the upload, and
// the leftovers go on the next upload.
async function deleteOtherResumes(userId: string, keepId: string): Promise<void> {
  const { data, error } = await supabase
    .from("resumes")
    .delete()
    .eq("user_id", userId)
    .neq("id", keepId)
    .select("file_path");
  if (error) {
    console.error(`user ${userId}: deleting previous resumes failed: ${error.message}`);
    return;
  }
  const paths = data.map((row) => row.file_path as string);
  if (paths.length === 0) return;
  const { error: storageError } = await supabase.storage.from(BUCKET).remove(paths);
  if (storageError) {
    console.error(`user ${userId}: deleting previous resume files failed: ${storageError.message}`);
  }
}

async function findResume(
  userId: string,
  fileHash: string,
): Promise<{ id: string; gemini_profile: unknown } | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select("id, gemini_profile")
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .maybeSingle();
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as { id: string; gemini_profile: unknown } | null;
}

// Two uploads of the same file at once both reach here, and the unique (user_id, file_hash) keeps one row.
async function insertResume(userId: string, filePath: string, fileHash: string): Promise<string> {
  const { error } = await supabase
    .from("resumes")
    .upsert(
      { user_id: userId, file_path: filePath, file_hash: fileHash },
      { onConflict: "user_id,file_hash", ignoreDuplicates: true },
    );
  if (error) throw new Error(`Could not save resume: ${error.message}`);
  const row = await findResume(userId, fileHash);
  if (!row) throw new Error("Saved resume could not be read back");
  return row.id;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
