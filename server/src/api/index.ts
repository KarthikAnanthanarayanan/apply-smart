import { serve } from "@hono/node-server";
import { listMatches, matchCards } from "../matching/listMatches.js";
import { listenForScoring } from "../matching/scoringEvents.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import {
  API_BOSS_OPTIONS,
  isScoring,
  PARSE_RESUME,
  queueForUser,
  SCORE_MATCHES,
  scoreIfStale,
  startBoss,
} from "../worker/queues.js";
import { API_PREFIX, createApp, readCorsOrigins } from "./app.js";
import { readJwks, userIdFromToken } from "./middleware/auth.js";
import { cachedFirstPage, isFirstPage, listFeed } from "../jobs/search/listFeed.js";
import { countActiveBoards, countJobs, loadJobKinds } from "../../../database/queries/feed.js";
import { countMatches, countMatchViews, setApplied } from "../../../database/queries/matches.js";
import { recordApply, recordJobsSeen } from "../../../database/queries/feedback.js";
import { newestUserJobFailed } from "../../../database/queries/pgboss.js";
import { loadProfile, matchesStale } from "../../../database/queries/profiles.js";
import { ConfirmedProfileSchema } from "../resumes/profile.js";
import { addressReader } from "./clientAddress.js";
import type { JobStats } from "./types.js";
import { DAY_MS } from "../shared/time.js";
import { ScoringRelay } from "./scoringStream.js";

const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS);
// How many proxies in front of the API append to X-Forwarded-For, from TRUSTED_PROXY_HOPS (default 0, none).
const proxyHops = Number(process.env.TRUSTED_PROXY_HOPS?.trim() || 0);
if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 10) {
  throw new Error(`TRUSTED_PROXY_HOPS must be a whole number from 0 to 10, got "${process.env.TRUSTED_PROXY_HOPS}"`);
}
const port = Number(process.env.API_PORT?.trim() || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`API_PORT must be a port number from 1 to 65535, got "${process.env.API_PORT}"`);
}
const boss = await startBoss(API_BOSS_OPTIONS);
// The worker's scoring runs, heard on their own connection, for GET /matches/stream.
const scoringRuns = new ScoringRelay();
const scoringEvents = listenForScoring((event) => scoringRuns.handle(event));

// The visitor feed's first page, built now so the first visitor doesn't wait for it.
cachedFirstPage().catch((err: unknown) => console.warn("Building the feed's first page failed:", err));

// Read at startup, so a missing or unusable SUPABASE_JWT_KEYS stops the API straight away.
const jwtKeys = readJwks();
// How it works: the open jobs read each night and the employer boards they come from, counted once a day; and the work
// modes and employment types the job filters offer.
let stats: { at: number; stats: Promise<JobStats> } | null = null;
const app = createApp(
  {
    userIdFromToken: (token) => userIdFromToken(token, jwtKeys),
    loadResumeStatus,
    uploadResume: (userId, bytes, fileName) => uploadResume((data) => queueForUser(boss, PARSE_RESUME, data), userId, bytes, fileName),
    confirmProfile: (userId, body) =>
      confirmProfile(
        {
          queue: (id) => queueForUser(boss, SCORE_MATCHES, { userId: id }),
          lastRunFailed: (id) => newestUserJobFailed(boss.getDb(), SCORE_MATCHES, id),
        },
        userId,
        body,
      ),
    listMatches: (userId, query, filterQuery) => listMatches(userId, query, undefined, filterQuery),
    setApplied: (userId, jobId, applied) => setApplied(userId, jobId, applied ? new Date().toISOString() : null),
    topUpYours: (userId) => queueForUser(boss, SCORE_MATCHES, { userId }),
    feedback: { seen: recordJobsSeen, applied: recordApply },
    // Opening the app: a user whose matches are stale gets a scoring run, which the page follows (GET /matches/stream).
    loadProfile: async (userId) => {
      const [saved, matches, scoring] = await Promise.all([
        loadProfile(userId),
        countMatches(userId),
        scoreIfStale(boss, userId, matchesStale),
      ]);
      const parsed = ConfirmedProfileSchema.safeParse(saved);
      return { profile: parsed.success ? parsed.data : null, matches, scoring };
    },
    scoring: {
      runs: scoringRuns,
      isScoring: (userId) => isScoring(boss, userId),
      lastRunFailed: (userId) => newestUserJobFailed(boss.getDb(), SCORE_MATCHES, userId),
      matchCards,
      countMatchViews,
    },
    listFeed: (query) => (isFirstPage(query) ? cachedFirstPage() : listFeed(query)),
    listOtherJobs: (userId, query) => listFeed(query, userId),
    loadStats: () => {
      if (!stats || Date.now() - stats.at > DAY_MS) {
        const counted = Promise.all([countJobs(), countActiveBoards(), loadJobKinds()]).then(([jobs, employers, kinds]) => ({
          jobs,
          employers,
          ...kinds,
        }));
        counted.catch(() => {
          stats = null;
        });
        stats = { at: Date.now(), stats: counted };
      }
      return stats.stats;
    },
    clientAddress: addressReader(proxyHops),
  },
  { corsOrigins },
);

const server = serve({ fetch: app.fetch, port }, () => console.log(`API listening on http://localhost:${port}${API_PREFIX}`));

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
