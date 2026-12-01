import { serve } from "@hono/node-server";
import { databaseStore, deleteAccount } from "../account/deleteAccount.js";
import { listMatches } from "../matching/listMatches.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import {
  deleteQueuedUserJobs,
  queueMatchScoring,
  queueResumeParse,
  startBoss,
} from "../worker/queues.js";
import { API_PREFIX, createApp, readApiPort } from "./app.js";
import { userIdFromToken } from "./middleware/auth.js";
import { activityRecorder } from "./middleware/activity.js";
import { touchLastActive } from "../../../database/queries/profiles.js";
import { checkSettings } from "../shared/env.js";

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
  listMatches: (userId, query) => listMatches(userId, query),
  deleteAccount: (userId) =>
    deleteAccount(
      userId,
      databaseStore((id) => deleteQueuedUserJobs(boss, id)),
    ),
});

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
