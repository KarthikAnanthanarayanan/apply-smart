import path from "node:path";
import dotenv from "dotenv";
import { PgBoss, type Queue } from "pg-boss";
import type { JobBoard } from "../services/ats/index.js";

export type { PgBoss };

dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env") });

// The nightly chain, each step queued when the one before it finishes:
//   dispatch-job-syncs (2am) -> sync-{board}-jobs -> tag-job-titles -> cleanse-data -> dispatch-match-scoring -> score-matches
// And weekly: discover-companies (Saturday 10am).

// Initial Queue: one message at 2am -> worker then reads db and fans out one message per company.
export const DISPATCH_JOB_SYNCS = "dispatch-job-syncs";
// Shared by the nightly and manual messages so two dispatches never run at once, for deduping runs using a base key.
export const DISPATCH_SINGLETON_KEY = "dispatch-job-syncs";

// Links every unlinked job to its standard titles in one pass, so Gemini sees each distinct title once per run.
// Queued by the last company sync to finish.
export const TAG_JOB_TITLES = "tag-job-titles";
export const TAG_SINGLETON_KEY = "tag-job-titles";

// Deletes companies with no Australian jobs for 30 days or failing 7 nights in a row, and jobs not updated in 20 days,
// then logs the health report.
// Queued when tagging finishes.
export const CLEANSE_DATA = "cleanse-data";
export const CLEANSE_SINGLETON_KEY = "cleanse-data";

// One message per user: scores that user's next candidate jobs against their resume. Keyed by user id, so a user
// has at most one run active and one waiting.
export const SCORE_MATCHES = "score-matches";
// Queued when cleansing finishes: fans out one score-matches message per user, so newly tagged jobs get scored.
export const DISPATCH_MATCH_SCORING = "dispatch-match-scoring";
export const DISPATCH_SCORING_SINGLETON_KEY = "dispatch-match-scoring";

// One message per upload: reads the stored resume, has Gemini parse it and saves the profile. Keyed by user id, so
// a user has at most one parse running and one waiting; the worker always keeps the newest upload's result.
export const PARSE_RESUME = "parse-resume";

// Priority for messages a user is waiting on (a confirm's scoring run). pg-boss fetches higher priorities first, and
// one score-matches worker only takes these.
export const ON_DEMAND_PRIORITY = 10;

// Weekly: finds new company boards in Common Crawl's newest snapshot and saves those with an Australian job.
export const DISCOVER_COMPANIES = "discover-companies";
export const DISCOVER_SINGLETON_KEY = "discover-companies";

// Board-specific Queues: one per job board, each fetches and saves its companies' jobs.
export const SYNC_JOBS_QUEUES: Record<JobBoard, string> = {
  greenhouse: "sync-greenhouse-jobs",
  lever: "sync-lever-jobs",
  ashby: "sync-ashby-jobs",
  workday: "sync-workday-jobs",
  workable: "sync-workable-jobs",
  teamtailor: "sync-teamtailor-jobs",
  bamboohr: "sync-bamboohr-jobs",
};

// Workers per sync queue. Workday, BambooHR and Teamtailor give every company its own host, so several companies
// can be fetched at once without hitting one host harder; the other boards share one API host and stay at 1.
export const SYNC_CONCURRENCY: Partial<Record<JobBoard, number>> = {
  workday: 5,
  bamboohr: 5,
  teamtailor: 5,
};

const HOUR = 60 * 60;

type QueueSettings = Pick<Queue, "policy" | "retryLimit" | "retryDelay" | "expireInSeconds">;

export const QUEUE_SETTINGS: Record<string, QueueSettings> = {
  [DISPATCH_JOB_SYNCS]: { policy: "exclusive", retryLimit: 1, retryDelay: 15 * 60, expireInSeconds: 15 * 60 },
  // singleton: the per-company key sent with each message. A Workday company fetching descriptions for every new
  // job can take most of an hour.
  ...Object.fromEntries(
    Object.values(SYNC_JOBS_QUEUES).map((queue) => [
      queue,
      { policy: "singleton", retryLimit: 1, retryDelay: 15 * 60, expireInSeconds: 2 * HOUR },
    ]),
  ),
  [TAG_JOB_TITLES]: { policy: "exclusive", retryLimit: 1, retryDelay: 15 * 60, expireInSeconds: 2 * HOUR },
  [CLEANSE_DATA]: { policy: "exclusive", retryLimit: 1, retryDelay: 15 * 60, expireInSeconds: 30 * 60 },
  [DISPATCH_MATCH_SCORING]: { policy: "exclusive", retryLimit: 1, retryDelay: 15 * 60, expireInSeconds: 15 * 60 },
  [SCORE_MATCHES]: { policy: "stately", retryLimit: 1, retryDelay: 60, expireInSeconds: 15 * 60 },
  [PARSE_RESUME]: { policy: "stately", retryLimit: 2, retryDelay: 20, expireInSeconds: 5 * 60 },
  // Verifying thousands of new boards one request a second per board takes hours.
  [DISCOVER_COMPANIES]: { policy: "exclusive", retryLimit: 1, retryDelay: HOUR, expireInSeconds: 12 * HOUR },
};

// Starts the framework and makes sure every queue exists with the settings above (only on startup / deployment).
export async function startBoss(): Promise<PgBoss> {
  const { DATABASE_URL } = process.env;
  if (!DATABASE_URL) {
    throw new Error(
      "Missing required environment variable: DATABASE_URL. " +
        "Set it in server/.env (see server/.env.example).",
    );
  }

  const boss = new PgBoss(DATABASE_URL);
  boss.on("error", (err) => console.error("pg-boss error:", err));
  await boss.start();

  for (const [name, { policy, ...options }] of Object.entries(QUEUE_SETTINGS)) {
    // createQueue leaves an existing queue as it is, so changed retry or expiry settings are applied with updateQueue.
    // A queue's policy can't change once it exists.
    if (await boss.getQueue(name)) await boss.updateQueue(name, options);
    else await boss.createQueue(name, { policy, ...options });
  }

  return boss;
}
