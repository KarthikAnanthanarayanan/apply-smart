import { serve } from "@hono/node-server";
import { listMatches, matchCards } from "../matching/listMatches.js";
import { listenForScoring } from "../matching/scoringEvents.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import {
  API_BOSS_OPTIONS,
  isScoring,
  lastScoringFailed,
  queueMatchScoring,
  queueResumeParse,
  SCORE_MATCHES,
  scoreIfStale,
  startBoss,
} from "../worker/queues.js";
import { API_PREFIX, createApp, readApiPort, readCorsOrigins, readProxyHops } from "./app.js";
import { readJwks, userIdFromToken } from "./middleware/auth.js";
import { checkSettings } from "../shared/env.js";
import { cachedFirstPage, isFirstPage, listFeed } from "../jobs/search/listFeed.js";
import { countActiveBoards, countRows, loadJobKinds } from "../../../database/queries/feed.js";
import { countMatches, countMatchViews, setApplied } from "../../../database/queries/matches.js";
import { recordApply, recordJobsSeen } from "../../../database/queries/feedback.js";
import { loadProfile, matchesStale } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema } from "../resumes/profile.js";
import { addressReader } from "./clientAddress.js";
import type { JobStats } from "./types.js";
import { ScoringRelay } from "./scoringStream.js";

// This connects boss to API

checkSettings();
const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS);
const proxyHops = readProxyHops(process.env.TRUSTED_PROXY_HOPS);
const port = readApiPort(process.env.API_PORT);
const boss = await startBoss(API_BOSS_OPTIONS);
// The worker's scoring runs, heard on their own connection, for GET /matches/stream.
const scoringRuns = new ScoringRelay();
const scoringEvents = listenForScoring((event) => scoringRuns.handle(event));

// The visitor feed's first page, built now so the first visitor doesn't wait for it.
const firstPage = cachedFirstPage(() => listFeed({}));
firstPage().catch((err: unknown) => console.warn("Building the feed's first page failed:", err));

// This creates the whole app for the user by registering the functions API calls (app.userIdFromToken(...))

// Read at startup, so a missing or unusable SUPABASE_JWT_KEYS stops the API straight away.
const jwtKeys = readJwks();
const app = createApp(
  {
    userIdFromToken: (token) => userIdFromToken(token, jwtKeys),
    loadResumeStatus,
    uploadResume: (userId, bytes, fileName) => uploadResume((data) => queueResumeParse(boss, data), userId, bytes, fileName),
    confirmProfile: (userId, body) =>
      confirmProfile(
        { queue: (id) => queueMatchScoring(boss, id, SCORE_MATCHES), lastRunFailed: (id) => lastScoringFailed(boss, id) },
        userId,
        body,
      ),
    listMatches: (userId, query, filterQuery) => listMatches(userId, query, undefined, filterQuery),
    setApplied: (userId, jobId, applied) => setApplied(userId, jobId, applied ? new Date().toISOString() : null),
    topUpYours: (userId) => queueMatchScoring(boss, userId, SCORE_MATCHES),
    feedback: { seen: recordJobsSeen, applied: recordApply },
    // Opening the app: a user whose matches are stale gets a scoring run, which the page follows (GET /matches/stream).
    loadProfile: async (userId) => {
      const [saved, matches, scoring] = await Promise.all([
        loadProfile(userId),
        countMatches(userId),
        scoreIfStale(boss, userId, matchesStale),
      ]);
      const parsed = ConfirmedProfileSchema.safeParse(saved);
      return { profile: parsed.success ? parsed.data : null, matches, scoring, shortlist: matches };
    },
    scoring: {
      runs: scoringRuns,
      isScoring: (userId) => isScoring(boss, userId),
      lastRunFailed: (userId) => lastScoringFailed(boss, userId),
      matchCards: (userId, jobIds) => matchCards(userId, jobIds),
      countMatchViews,
    },
    listFeed: (query) => (isFirstPage(query) ? firstPage() : listFeed(query)),
    listOtherJobs: (userId, query) => listFeed(query, undefined, userId),
    loadStats: cachedStats(),
    clientAddress: addressReader(proxyHops),
  },
  { corsOrigins },
);

// How it works: the open jobs read each night and the employer boards they come from, counted once a day; and the work
// modes and employment types the job filters offer.
function cachedStats(): () => Promise<JobStats> {
  let cached: { at: number; stats: Promise<JobStats> } | null = null;
  return () => {
    if (!cached || Date.now() - cached.at > 24 * 60 * 60_000) {
      const stats = Promise.all([countRows("jobs"), countActiveBoards(), loadJobKinds()]).then(([jobs, employers, kinds]) => ({
        jobs,
        employers,
        ...kinds,
      }));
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
  await scoringEvents.stop();
  try {
    await boss.stop({ graceful: true });
  } catch (err) {
    console.error("pg-boss did not stop cleanly:", err);
    process.exitCode = 1;
  }
}

process.on("SIGINT", (signal) => void shutdown(signal));
process.on("SIGTERM", (signal) => void shutdown(signal));
