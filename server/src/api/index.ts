import { serve } from "@hono/node-server";
import { databaseStore, deleteAccount } from "../account/deleteAccount.js";
import { listMatches } from "../matching/listMatches.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import {
  deleteQueuedUserJobs,
  isScoring,
  lastScoringFailed,
  queueMatchScoring,
  queueResumeParse,
  SCORE_MATCHES,
  startBoss,
} from "../worker/queues.js";
import { API_PREFIX, createApp, readApiPort, readCorsOrigins, readProxyHops } from "./app.js";
import { userIdFromToken } from "./middleware/auth.js";
import { activityRecorder } from "./middleware/activity.js";
import { touchLastActive } from "../../../database/queries/profiles.js";
import { checkSettings } from "../shared/env.js";
import { listFeed } from "../jobs/search/listFeed.js";
import { countActiveBoards, countRows } from "../../../database/queries/feed.js";
import { countMatches, setApplied } from "../../../database/queries/matches.js";
import { loadProfile, loadShortlistSize } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema } from "../resumes/profile.js";
import { addressReader } from "./clientAddress.js";
import { reportError, startMonitoring, stopMonitoring } from "../shared/monitoring.js";
import type { JobStats } from "./types.js";

// This connects boss to API

checkSettings();
const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS);
const proxyHops = readProxyHops(process.env.TRUSTED_PROXY_HOPS);
const port = readApiPort(process.env.API_PORT);
await startMonitoring("api");
const boss = await startBoss({ max: 2, supervise: false, schedule: false });

// This creates the whole app for the user by registering the functions API calls (app.userIdFromToken(...))

const app = createApp(
  {
    userIdFromToken,
    recordActivity: activityRecorder(touchLastActive),
    loadResumeStatus,
    uploadResume: (userId, bytes) => uploadResume((data) => queueResumeParse(boss, data), userId, bytes),
    confirmProfile: (userId, body) =>
      confirmProfile(
        { queue: (id) => queueMatchScoring(boss, id, SCORE_MATCHES), lastRunFailed: (id) => lastScoringFailed(boss, id) },
        userId,
        body,
      ),
    listMatches: (userId, query, filterQuery) => listMatches(userId, query, undefined, filterQuery),
    setApplied: (userId, jobId, applied) => setApplied(userId, jobId, applied ? new Date().toISOString() : null),
    loadProfile: async (userId) => {
      const [saved, matches, scoring, shortlist] = await Promise.all([
        loadProfile(userId),
        countMatches(userId),
        isScoring(boss, userId),
        loadShortlistSize(userId),
      ]);
      const parsed = ConfirmedProfileSchema.safeParse(saved);
      return { profile: parsed.success ? parsed.data : null, matches, scoring, shortlist };
    },
    listFeed: (query) => listFeed(query),
    listOtherJobs: (userId, query) => listFeed(query, undefined, userId),
    loadStats: cachedStats(),
    clientAddress: addressReader(proxyHops),
    deleteAccount: (userId) =>
      deleteAccount(
        userId,
        databaseStore((id) => deleteQueuedUserJobs(boss, id)),
      ),
  },
  { corsOrigins, reportError },
);

// How it works: the open jobs read each night and the employer boards they come from, counted once a day.
function cachedStats(): () => Promise<JobStats> {
  let cached: { at: number; stats: Promise<JobStats> } | null = null;
  return () => {
    if (!cached || Date.now() - cached.at > 24 * 60 * 60_000) {
      const stats = Promise.all([countRows("jobs"), countActiveBoards()]).then(([jobs, employers]) => ({ jobs, employers }));
      stats.catch(() => {
        cached = null;
      });
      cached = { at: Date.now(), stats };
    }
    return cached.stats;
  };
}

const server = serve({ fetch: app.fetch, port }, () => console.log(`API listening on http://localhost:${port}${API_PREFIX}`));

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
  await stopMonitoring();
}

process.on("SIGINT", (signal) => void shutdown(signal));
process.on("SIGTERM", (signal) => void shutdown(signal));
