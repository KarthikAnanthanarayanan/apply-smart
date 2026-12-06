import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../database/queries/profiles.js";
import {
  addResume,
  deleteOlderResumes,
  deleteResume,
  loadLatestResume,
  loadUploads,
  updateResume,
  uploadResumeFile,
  type ResumeRow,
} from "../../../database/queries/resumes.js";
import { detectFormat } from "./extractText.js";
import { resumeFilePath } from "./fileName.js";
import type { ParseResumeData } from "./resumes.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit

export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";
// Gemini reads at most this many of a user's resumes a day; locally (npm run dev) there's no cap, to test many resumes.
export const DAILY_PARSES = process.env.APP_ENV === "local" && process.env.NO_RESUME_CAP === "1" ? 1_000_000 : 5;
export const DAILY_LIMIT = "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow.";

export type UploadResult = { ok: true; resumeId: string; status: "parsing" | "ready" } | { ok: false; reason: string };

// Database and storage calls, passed in so tests can run without them.
export interface ResumeStore {
  loadUploads: typeof loadUploads;
  loadLatestResume: typeof loadLatestResume;
  createProfileIfMissing: typeof createProfileIfMissing;
  addResume: typeof addResume;
  deleteResume: typeof deleteResume;
  uploadResumeFile: typeof uploadResumeFile;
  updateResume: typeof updateResume;
  deleteOlderResumes: typeof deleteOlderResumes;
}

const resumeStore: ResumeStore = {
  loadUploads,
  loadLatestResume,
  createProfileIfMissing,
  addResume,
  deleteResume,
  uploadResumeFile,
  updateResume,
  deleteOlderResumes,
};

// Stores a resume and queues it for parseResume. A file the user uploaded before (the same bytes) reuses its parse; a new
// one is a new row of theirs in resumes, and they may add DAILY_PARSES in 24 hours. Its file is stored under the name
// they uploaded it under (fileName.ts), which stays the row's once the file is deleted.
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
  const uploads = await store.loadUploads(userId, fileHash);
  const existing = uploads.find((row) => row.parse_status !== "failed");
  if (existing) return reuploaded(queueParse, existing, store, bytes, format.mime);
  const reparse = uploads.length > 0; // read before and failed: reading it again is a re-parse

  // resumes.user_id references profiles, so create profile first
  await store.createProfileIfMissing(userId);
  // The row first, so a file over the day's limit is never stored. Two uploads of the same file at once both reach
  // here and get one row: each stores the same bytes at its path.
  const saved = await store.addResume(userId, resumeFilePath(userId, fileName, format.extension), fileHash, DAILY_PARSES);
  if (!saved) return { ok: false, reason: DAILY_LIMIT };
  const { row, added } = saved;
  if (row.parse_status === "ready") return { ok: true, resumeId: row.id, status: "ready" };
  try {
    await store.uploadResumeFile(row.file_path, bytes, format.mime);
  } catch (err) {
    // Not stored, so not uploaded: its row goes, unless another upload of the file made it.
    if (added) await store.deleteResume(row.id).catch(() => {});
    throw err;
  }

  // Queue for parsing!
  await queueParse({ userId, resumeId: row.id, ...(reparse && { reparse }) });
  return { ok: true, resumeId: row.id, status: "parsing" };
}

// A file the user uploaded before that didn't fail: parsed, or still parsing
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
  if (existing.parse_status === "ready" && isLatest) return { ok: true, resumeId: existing.id, status: "ready" };

  // It's the newest upload now, and a parse queued again below is timed from now (loadResumeStatus reports one still
  // parsing an hour after upload as failed). There's always a column to update: an empty update matched no row, which
  // read as the resume being deleted. A parsed one needs no file; one still parsing gets its file stored again, as
  // deleting an older resume of the same name may have removed it.
  const update: Partial<ResumeRow> = { uploaded_at: new Date().toISOString() };
  if (existing.parse_status === "parsing") await store.uploadResumeFile(existing.file_path, bytes, mime);
  const uploadedAt = await store.updateResume(existing.id, update);
  if (uploadedAt === null) throw new Error("This resume was deleted while it was being uploaded");
  const row = { ...existing, uploaded_at: uploadedAt };

  // this is when the resume was parsed but was uploaded a while back with many reuploads in the middle so cleanup older ones
  if (row.parse_status === "ready") {
    await store.deleteOlderResumes(row);
    return { ok: true, resumeId: row.id, status: "ready" };
  }

  // one still parsing is queued again (its parse may have been lost)
  await queueParse({ userId: row.user_id, resumeId: row.id });
  return { ok: true, resumeId: row.id, status: "parsing" };
}
