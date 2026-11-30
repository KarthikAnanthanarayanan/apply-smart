import { serve } from "@hono/node-server";
import { supabase } from "../../../database/queries/client.js";
import { databaseStore, deleteAccount } from "../account/deleteAccount.js";
import { listMatches } from "../matches/listMatches.js";
import { confirmProfile } from "../resumes/confirmProfile.js";
import { loadResumeStatus } from "../resumes/resumes.js";
import { uploadResume } from "../resumes/uploadResume.js";
import { runOnDemand } from "../services/gemini/priority.js";
import { startBoss } from "../worker/queues.js";
import { API_PREFIX, createApp } from "./app.js";

const DEFAULT_PORT = 3001;

// pg-boss is started only to send jobs (confirmProfile queues scoring); the worker process runs them and its
// maintenance. Two connections keep the API well inside the database pooler's client limit alongside the worker.
const boss = await startBoss({ max: 2, supervise: false, schedule: false });

const app = createApp({
  userIdFromToken: async (token) => {
    const { data, error } = await supabase.auth.getUser(token);
    return error || !data.user ? null : data.user.id;
  },
  loadResumeStatus,
  uploadResume: (userId, bytes) => uploadResume(boss, userId, bytes),
  // Role mapping may call Gemini while the user waits, so it takes the on-demand slot.
  confirmProfile: (userId, body) =>
    runOnDemand(() => confirmProfile(boss, userId, body)),
  listMatches: (userId, query) => listMatches(userId, query),
  deleteAccount: (userId) => deleteAccount(userId, databaseStore(boss)),
});

const port = Number(process.env.API_PORT ?? DEFAULT_PORT);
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
