import { createHash } from "node:crypto";
import type { PgBoss } from "pg-boss";
import { supabase } from "../../../database/queries/client.js";
import { detectFormat } from "../services/resume/extractText.js";
import {
  BUCKET,
  deleteOlderResumes,
  loadLatestResume,
  loadResume,
  queueResumeParse,
  type ResumeRow,
} from "./resumes.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit

export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";

export type UploadResult =
  | { ok: true; resumeId: string; status: "parsing" | "ready" }
  | { ok: false; reason: string };

// Uploads resume for parseResume to take (sit on either end of parse-resume queue)
export async function uploadResume(
  boss: PgBoss,
  userId: string,
  bytes: Uint8Array,
): Promise<UploadResult> {
  if (bytes.byteLength === 0)
    return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES)
    return { ok: false, reason: FILE_TOO_LARGE };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex"); // based on bytes (content)
  const existing = await loadResume({ user_id: userId, file_hash: fileHash });
  if (existing) return reuploaded(boss, existing);

  // resumes.user_id references profiles, so create profile first
  const { error: profileError } = await supabase
    .from("profiles")
    .upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (profileError)
    throw new Error(`Could not create profile: ${profileError.message}`);

  const filePath = `${userId}/${fileHash}.${format.extension}`;
  const { error: storageError } = await supabase.storage
    .from(BUCKET)
    .upload(filePath, bytes, { contentType: format.mime, upsert: true });
  if (storageError)
    throw new Error(`Could not store resume: ${storageError.message}`);

  // Two uploads of the same file at once both reach here, and the unique (user_id, file_hash) keeps one row
  const { error } = await supabase
    .from("resumes")
    .upsert(
      { user_id: userId, file_path: filePath, file_hash: fileHash },
      { onConflict: "user_id,file_hash", ignoreDuplicates: true },
    );
  if (error) throw new Error(`Could not save resume: ${error.message}`);
  const row = await loadResume({ user_id: userId, file_hash: fileHash });
  if (!row) throw new Error("Saved resume could not be read back");

  // Queue for parsing!
  await queueResumeParse(boss, { userId, resumeId: row.id });
  return {
    ok: true,
    resumeId: row.id,
    status: row.parse_status === "ready" ? "ready" : "parsing",
  };
}

// Covers all cases for past resume and reupload
async function reuploaded(
  boss: PgBoss,
  existing: ResumeRow,
): Promise<UploadResult> {
  const latest = await loadLatestResume(existing.user_id);
  const isLatest = latest?.id === existing.id;
  // existing comes from current fileHash which is built using its contents
  // so if the current file has already been stored and is latest, just return as no parsing etc. is needed
  if (existing.parse_status === "ready" && isLatest)
    return { ok: true, resumeId: existing.id, status: "ready" };

  // if it isn't the latest but its saved as a prior resume which failed parsing, update status
  const update: Partial<ResumeRow> = {};
  if (!isLatest) update.uploaded_at = new Date().toISOString();
  if (existing.parse_status === "failed") {
    update.parse_status = "parsing";
    update.parse_error = null;
  }
  const { data, error } = await supabase // update uploaded at to match above date change
    .from("resumes")
    .update(update)
    .eq("id", existing.id)
    .select("uploaded_at");
  if (error) throw new Error(`Could not update resume: ${error.message}`);
  if (data.length === 0)
    throw new Error("This resume was deleted while it was being uploaded");
  const row = {
    ...existing,
    ...update,
    uploaded_at: data[0]!.uploaded_at as string,
  };

  // this is when the resume was parsed but was uploaded a while back with many reuploads in the middle so cleanup older ones
  if (row.parse_status === "ready") {
    await deleteOlderResumes(row);
    return { ok: true, resumeId: row.id, status: "ready" };
  }

  // jobs that had thier status's flipped to parsing are queued!
  await queueResumeParse(boss, { userId: row.user_id, resumeId: row.id });
  return { ok: true, resumeId: row.id, status: "parsing" };
}
