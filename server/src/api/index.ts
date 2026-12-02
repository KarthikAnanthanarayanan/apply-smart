import { serve } from "@hono/node-server";
import { databaseStore, deleteAccount } from "../account/deleteAccount.js";
import { listMatches } from "../matching/listMatches.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import {
  deleteQueuedUserJobs,
  isScoring,
  queueMatchScoring,
  queueResumeParse,
  startBoss,
} from "../worker/queues.js";
import { API_PREFIX, createApp, readApiPort } from "./app.js";
import { userIdFromToken } from "./middleware/auth.js";
import { activityRecorder } from "./middleware/activity.js";
import { touchLastActive } from "../../../database/queries/profiles.js";
import { checkSettings } from "../shared/env.js";
import { listFeed } from "../jobs/search/listFeed.js";
import { interpretSearch } from "../jobs/search/interpret.js";
import { countFeed, countRows } from "../../../database/queries/feed.js";
import { countMatches } from "../../../database/queries/matches.js";
import { loadProfile } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema } from "../resumes/profile.js";
import { clientAddress } from "./routes/public.js";
import type { JobStats } from "./types.js";

// This connects boss to API

checkSettings();
const boss = await startBoss({ max: 2, supervise: false, schedule: false });

// This creates the whole app for the user by registering the functions API calls (app.userIdFromToken(...))

const app = createApp({
  userIdFromToken,
  recordActivity: activityRecorder(touchLastActive),
  loadResumeStatus,
  uploadResume: (userId, bytes) =>
    uploadResume((data) => queueResumeParse(boss, data), userId, bytes),
  confirmProfile: (userId, body) =>
    confirmProfile((id) => queueMatchScoring(boss, id), userId, body),
  listMatches: (userId, query, filterQuery) => listMatches(userId, query, undefined, filterQuery),
  loadProfile: async (userId) => {
    const [saved, matches, scoring] = await Promise.all([loadProfile(userId), countMatches(userId), isScoring(boss, userId)]);
    const parsed = ConfirmedProfileSchema.safeParse(saved);
    return { profile: parsed.success ? parsed.data : null, matches, scoring };
  },
  listFeed: (query) => listFeed(query),
  interpretSearch: (text) => interpretSearch(text),
  loadStats: cachedStats(),
  clientAddress,
  deleteAccount: (userId) =>
    deleteAccount(
      userId,
      databaseStore((id) => deleteQueuedUserJobs(boss, id)),
    ),
});

function cachedStats(): () => Promise<JobStats> {
  let cached: { at: number; stats: Promise<JobStats> } | null = null;
  return () => {
    if (!cached || Date.now() - cached.at > 10 * 60_000) {
      const stats = Promise.all([
        countFeed({ p_standard_titles: null, p_remote: null, p_state: null, p_title_patterns: null, p_company: null, p_words: null }),
        countRows("companies"),
        countRows("standard_titles"),
      ]).then(([jobs, employers, standardTitles]) => ({ jobs, employers, standardTitles }));
      stats.catch(() => {
        cached = null;
      });
      cached = { at: Date.now(), stats };
    }
    return cached.stats;
  };
}

const port = readApiPort(process.env.API_PORT);
const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`API listening on http://localhost:${port}${API_PREFIX}`),
);

// Graceful shutdown
let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, stopping the API`);
  server.close();
  try {
    await boss.stop({ graceful: true });
  } catch (err) {
    console.error("pg-boss did not stop cleanly:", err);
    process.exitCode = 1;
  }
}

process.on("SIGINT", (signal) => void shutdown(signal));
process.on("SIGTERM", (signal) => void shutdown(signal));
