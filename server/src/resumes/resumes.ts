import {
  loadLatestParsedProfile,
  loadLatestResume,
  loadParsedProfile as loadParsedProfileRow,
  type ParseStatus,
} from "../../../database/queries/resumes.js";
import { ResumeProfileSchema, type ResumeProfile } from "./profile.js";

export interface ParseResumeData {
  userId: string;
  resumeId: string;
  reparse?: boolean; // a file read before and failed, uploaded again: its Gemini request waits behind first uploads
}

export interface ResumeStatus {
  resumeId: string;
  status: ParseStatus;
  error: string | null;
  profile: ResumeProfile | null;
  fileName: string | null;
}

// What the frontend polls after an upload: the newest upload's status, with the profile once it's ready.
export async function loadResumeStatus(
  userId: string,
  now = Date.now(),
  loadLatest: typeof loadLatestResume = loadLatestResume,
): Promise<ResumeStatus | null> {
  const latest = await loadLatest(userId);
  if (!latest) return null;
  // Every attempt at a parse is over well within this. One still parsing after it lost its queued parse (the worker
  // stopped during its last attempt), and would otherwise be polled forever; uploading the file again queues it again.
  if (latest.parse_status === "parsing" && now - Date.parse(latest.uploaded_at) > STALE_PARSE_MS) {
    return { resumeId: latest.id, status: "failed", error: PARSE_LOST, profile: null, fileName: latest.file_name };
  }
  const profile = latest.parse_status === "ready" ? await loadParsedProfile(latest.id) : null;
  return {
    resumeId: latest.id,
    status: latest.parse_status,
    error: latest.parse_error,
    profile,
    fileName: latest.file_name,
  };
}

const STALE_PARSE_MS = 60 * 60_000;
export const PARSE_LOST = "We couldn't read your resume just now. Please upload it again.";

// The newest parsed resume. While a newer upload is still parsing, or failed, this is the one before it.
export async function loadLatestResumeProfile(userId: string): Promise<ResumeProfile | null> {
  const parsed = ResumeProfileSchema.safeParse(await loadLatestParsedProfile(userId));
  return parsed.success ? parsed.data : null;
}

async function loadParsedProfile(resumeId: string): Promise<ResumeProfile | null> {
  const parsed = ResumeProfileSchema.safeParse(await loadParsedProfileRow(resumeId));
  return parsed.success ? parsed.data : null;
}
