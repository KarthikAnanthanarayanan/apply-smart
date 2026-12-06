import type { ConfirmResult } from "../resumes/confirmProfile.js";
import type { ResumeStatus } from "../resumes/resumes.js";
import type { UploadResult } from "../resumes/uploadResume.js";
import type { MatchPage } from "../matching/listMatches.js";
import type { Context } from "hono";
import type { FeedPage } from "../jobs/search/listFeed.js";
import type { ConfirmedProfile } from "../resumes/profile.js";
import type { ScoringStreamDeps } from "./scoringStream.js";

// Everything the routes need, passed in so tests can run the app without Supabase or pg-boss.
export interface ApiDeps {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  recordActivity: (userId: string) => void; // runs in the background, so it never holds up or fails a request
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  uploadResume: (userId: string, bytes: Uint8Array, fileName: string | null) => Promise<UploadResult>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
  listMatches: (userId: string, query: unknown, filterQuery: Record<string, string[] | undefined>) => Promise<MatchPage>;
  listOtherJobs: (userId: string, query: Record<string, string[] | undefined>) => Promise<FeedPage>;
  // The applied_at after the change (null once moved back), or undefined when the job doesn't exist.
  setApplied: (userId: string, jobId: string, applied: boolean) => Promise<string | null | undefined>;
  // Queues a scoring run for the user straight away, so Yours is back to its size rule after a job leaves or rejoins it.
  topUpYours: (userId: string) => Promise<void>;
  // What the user does with the jobs they're shown (job_matches' feedback), for retraining the match model.
  feedback: {
    seen: (userId: string, jobIds: string[]) => Promise<number>; // the number recorded: those in the top 20 of Yours
    applied: (userId: string, jobId: string) => Promise<void>; // the best place the job reached in Yours
  };
  loadProfile: (userId: string) => Promise<SavedProfile>;
  scoring: ScoringStreamDeps; // GET /matches/stream
}

interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number; // graded so far
  scoring: boolean;
  shortlist: number; // jobs the current or last scoring run grades
}

export interface JobStats {
  jobs: number;
  employers: number;
  workModes: string[]; // the work modes and employment types some job has, for the job filters
  employmentTypes: string[];
}

export interface PublicDeps {
  listFeed: (query: Record<string, string[] | undefined>) => Promise<FeedPage>;
  loadStats: () => Promise<JobStats>;
  clientAddress: (c: Context<ApiEnv>) => string;
}

// userId is set by the auth middleware from the verified token, and is the only user id a route may use.
export type ApiEnv = { Variables: { userId: string } };
