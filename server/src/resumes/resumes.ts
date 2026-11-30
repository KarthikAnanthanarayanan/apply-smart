import {
  loadLatestParsedProfile,
  loadLatestResume,
  loadParsedProfile as loadParsedProfileRow,
  type ParseStatus,
} from "../../../database/queries/resumes.js";
import {
  ResumeProfileSchema,
  type ResumeProfile,
} from "./profile.js";

export interface ParseResumeData {
  userId: string;
  resumeId: string;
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
  const parsed = ResumeProfileSchema.safeParse(await loadLatestParsedProfile(userId));
  return parsed.success ? parsed.data : null;
}

async function loadParsedProfile(
  resumeId: string,
): Promise<ResumeProfile | null> {
  const parsed = ResumeProfileSchema.safeParse(await loadParsedProfileRow(resumeId));
  return parsed.success ? parsed.data : null;
}

