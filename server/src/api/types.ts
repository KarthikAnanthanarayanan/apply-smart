import type { ConfirmResult } from "../resumes/confirmProfile.js";
import type { ResumeStatus } from "../resumes/resumes.js";
import type { UploadResult } from "../resumes/uploadResume.js";
import type { MatchPage } from "../matches/listMatches.js";
import type { SearchPage } from "../search/searchMatches.js";

// Everything the routes need, passed in so tests can run the app without Supabase or pg-boss.
export interface ApiDeps {
  userIdFromToken: (token: string) => Promise<string | null>; // null when the token isn't valid
  loadResumeStatus: (userId: string) => Promise<ResumeStatus | null>;
  uploadResume: (userId: string, bytes: Uint8Array) => Promise<UploadResult>;
  confirmProfile: (userId: string, body: unknown) => Promise<ConfirmResult>;
  listMatches: (userId: string, query: unknown) => Promise<MatchPage>;
  searchMatches: (userId: string, query: unknown) => Promise<SearchPage>;
  deleteAccount: (userId: string) => Promise<void>;
}

// userId is set by the auth middleware from the verified token, and is the only user id a route may use.
export type ApiEnv = { Variables: { userId: string } };
