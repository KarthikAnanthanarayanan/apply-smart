import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../database/queries/profiles.js";
import {
  deleteOlderResumes,
  insertResume,
  loadLatestResume,
  loadResume,
  removeResumeFiles,
  updateResume,
  uploadResumeFile,
  type ResumeRow,
} from "../../../database/queries/resumes.js";
import { detectFormat } from "./extractText.js";
import { errorMessage } from "../shared/errors.js";
import type { ParseResumeData } from "./resumes.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit

export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";

export type UploadResult =
  | { ok: true; resumeId: string; status: "parsing" | "ready" }
  | { ok: false; reason: string };

// Database and storage calls, passed in so tests can run without them.
export interface ResumeStore {
  loadResume: typeof loadResume;
  loadLatestResume: typeof loadLatestResume;
  createProfileIfMissing: typeof createProfileIfMissing;
  uploadResumeFile: typeof uploadResumeFile;
  insertResume: typeof insertResume;
  removeResumeFiles: typeof removeResumeFiles;
  updateResume: typeof updateResume;
  deleteOlderResumes: typeof deleteOlderResumes;
}

const resumeStore: ResumeStore = {
  loadResume,
  loadLatestResume,
  createProfileIfMissing,
  uploadResumeFile,
  insertResume,
  removeResumeFiles,
  updateResume,
  deleteOlderResumes,
};

// Uploads resume for parseResume to take (sit on either end of parse-resume queue)
export async function uploadResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  userId: string,
  bytes: Uint8Array,
  store: ResumeStore = resumeStore,
): Promise<UploadResult> {
  if (bytes.byteLength === 0)
    return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES)
    return { ok: false, reason: FILE_TOO_LARGE };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex"); // based on bytes (content)
  const existing = await store.loadResume({ user_id: userId, file_hash: fileHash });
  if (existing) return reuploaded(queueParse, existing, store, bytes, format.mime);

  // resumes.user_id references profiles, so create profile first
  await store.createProfileIfMissing(userId);

  const filePath = `${userId}/${fileHash}.${format.extension}`;
  await store.uploadResumeFile(filePath, bytes, format.mime);

  // Two uploads of the same file at once both reach here, and the unique (user_id, file_hash) keeps one row
  try {
    await store.insertResume(userId, filePath, fileHash);
  } catch (err) {
    const accountGone = /foreign key/i.test(errorMessage(err));
    const saved = accountGone ? await store.loadResume({ user_id: userId, file_hash: fileHash }).catch(() => undefined) : undefined;
    if (saved === null) await store.removeResumeFiles([filePath]).catch(() => {});
    throw err;
  }
  const row = await store.loadResume({ user_id: userId, file_hash: fileHash });
  if (!row) throw new Error("Saved resume could not be read back");

  // Queue for parsing!
  await queueParse({ userId, resumeId: row.id });
  return {
    ok: true,
    resumeId: row.id,
    status: row.parse_status === "ready" ? "ready" : "parsing",
  };
}

// Covers all cases for past resume and reupload
async function reuploaded(
  queueParse: (data: ParseResumeData) => Promise<void>,
  existing: ResumeRow,
  store: ResumeStore,
  bytes: Uint8Array,
  mime: string,
): Promise<UploadResult> {
  const latest = await store.loadLatestResume(existing.user_id);
  const isLatest = latest?.id === existing.id;
  // existing comes from current fileHash which is built using its contents
  // so if the current file has already been stored and is latest, just return as no parsing etc. is needed
  if (existing.parse_status === "ready" && isLatest)
    return { ok: true, resumeId: existing.id, status: "ready" };

  await store.uploadResumeFile(existing.file_path, bytes, mime);

  // if it isn't the latest but its saved as a prior resume which failed parsing, update status
  // It's the newest upload now, and a parse queued again below is timed from now (loadResumeStatus reports one still
  // parsing an hour after upload as failed). There's always a column to update: an empty update matched no row, which
  // read as the resume being deleted.
  const update: Partial<ResumeRow> = { uploaded_at: new Date().toISOString() };
  if (existing.parse_status === "failed") {
    update.parse_status = "parsing";
    update.parse_error = null;
  }
  const uploadedAt = await store.updateResume(existing.id, update);
  if (uploadedAt === null)
    throw new Error("This resume was deleted while it was being uploaded");
  const row = {
    ...existing,
    ...update,
    uploaded_at: uploadedAt,
  };

  // this is when the resume was parsed but was uploaded a while back with many reuploads in the middle so cleanup older ones
  if (row.parse_status === "ready") {
    await store.deleteOlderResumes(row);
    return { ok: true, resumeId: row.id, status: "ready" };
  }

  // jobs that had thier status's flipped to parsing are queued!
  await queueParse({ userId: row.user_id, resumeId: row.id });
  return { ok: true, resumeId: row.id, status: "parsing" };
}
