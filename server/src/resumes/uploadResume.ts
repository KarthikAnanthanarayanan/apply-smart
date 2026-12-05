import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../database/queries/profiles.js";
import {
  claimResumeParse,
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
export const DAILY_PARSES = 5; // Gemini reads at most this many of a user's resumes a day
export const DAILY_LIMIT = "You've uploaded 5 resumes today. Upload this one again tomorrow.";

export type UploadResult = { ok: true; resumeId: string; status: "parsing" | "ready" } | { ok: false; reason: string };

// Database and storage calls, passed in so tests can run without them.
export interface ResumeStore {
  claimResumeParse: typeof claimResumeParse;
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
  claimResumeParse,
  loadResume,
  loadLatestResume,
  createProfileIfMissing,
  uploadResumeFile,
  insertResume,
  removeResumeFiles,
  updateResume,
  deleteOlderResumes,
};

// Stores a resume and queues it for parseResume. A file the user uploaded before (the same bytes) reuses its parse; a new
// one takes one of their parses for the day. fileName: the name they uploaded it under, kept once the file is deleted.
export async function uploadResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  userId: string,
  bytes: Uint8Array,
  fileName: string | null = null,
  store: ResumeStore = resumeStore,
): Promise<UploadResult> {
  if (bytes.byteLength === 0) return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, reason: FILE_TOO_LARGE };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex"); // based on bytes (content)
  const existing = await store.loadResume({ user_id: userId, file_hash: fileHash });
  const filePath = `${userId}/${fileHash}.${format.extension}`;
  if (existing) return reuploaded(queueParse, existing, store, bytes, filePath, format.mime);

  // resumes.user_id references profiles, so create profile first
  await store.createProfileIfMissing(userId);
  if (!(await store.claimResumeParse(userId, DAILY_PARSES))) return { ok: false, reason: DAILY_LIMIT };

  await store.uploadResumeFile(filePath, bytes, format.mime);

  // Two uploads of the same file at once both reach here, and the unique (user_id, file_hash) keeps one row
  try {
    await store.insertResume(userId, filePath, fileHash, cleanFileName(fileName));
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
  filePath: string,
  mime: string,
): Promise<UploadResult> {
  const latest = await store.loadLatestResume(existing.user_id);
  const isLatest = latest?.id === existing.id;
  const reparse = existing.parse_status === "failed"; // read before and failed: reading it again is a re-parse
  // existing comes from current fileHash which is built using its contents
  // so if the current file has already been stored and is latest, just return as no parsing etc. is needed
  if (existing.parse_status === "ready" && isLatest) return { ok: true, resumeId: existing.id, status: "ready" };

  // It's the newest upload now, and a parse queued again below is timed from now (loadResumeStatus reports one still
  // parsing an hour after upload as failed). There's always a column to update: an empty update matched no row, which
  // read as the resume being deleted. A parsed one needs no file; one parsed again does, and takes a parse.
  const update: Partial<ResumeRow> = { uploaded_at: new Date().toISOString() };
  if (existing.parse_status !== "ready") {
    if (existing.parse_status === "failed") {
      if (!(await store.claimResumeParse(existing.user_id, DAILY_PARSES))) return { ok: false, reason: DAILY_LIMIT };
      update.parse_status = "parsing";
      update.parse_error = null;
    }
    await store.uploadResumeFile(filePath, bytes, mime);
    update.file_path = filePath;
  }
  const uploadedAt = await store.updateResume(existing.id, update);
  if (uploadedAt === null) throw new Error("This resume was deleted while it was being uploaded");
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
  await queueParse({ userId: row.user_id, resumeId: row.id, ...(reparse && { reparse }) });
  return { ok: true, resumeId: row.id, status: "parsing" };
}

// The name the file was uploaded under, without a folder, on one line and at most 255 characters; null when it has none.
export function cleanFileName(name: string | null): string | null {
  const base = name
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return base ? base.slice(0, 255) : null;
}
