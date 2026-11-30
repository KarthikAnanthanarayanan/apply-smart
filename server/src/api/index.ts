import { serve } from "@hono/node-server";
import { databaseStore, deleteAccount } from "./logic/deleteAccount.js";
import { listMatches } from "../matches/listMatches.js";
import { searchUserMatches } from "../search/searchMatches.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import { startBoss } from "../worker/queues.js";
import { API_PREFIX, createApp, readApiPort } from "./app.js";
import { userIdFromToken } from "./middleware/auth.js";


// pg-boss is started only to send jobs (confirmProfile queues scoring); the worker process runs them and its
// maintenance. Two connections keep the API well inside the database pooler's client limit alongside the worker.
const boss = await startBoss({ max: 2, supervise: false, schedule: false });

const app = createApp({
  userIdFromToken,
  loadResumeStatus,
  uploadResume: (userId, bytes) => uploadResume(boss, userId, bytes),
  confirmProfile: (userId, body) => confirmProfile(boss, userId, body),
  listMatches: (userId, query) => listMatches(userId, query),
  searchMatches: (userId, query) => searchUserMatches(userId, query),
  deleteAccount: (userId) => deleteAccount(userId, databaseStore(boss)),
});

const port = readApiPort(process.env.API_PORT);
const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`API listening on http://localhost:${port}${API_PREFIX}`),
);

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
