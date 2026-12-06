import "../../../database/env.js";
import { PgBoss, type ConstructorOptions, type JobWithMetadata, type Queue } from "pg-boss";
import type { JobBoard } from "../jobs/boards/shared/http.js";
import type { ParseResumeData } from "../resumes/resumes.js";
import {
  countUnfinishedJobs,
  countUnfinishedUserJobs,
  newestUserJobFailed,
  raiseQueuedPriority,
  replaceQueuedData,
} from "../../../database/queries/pgboss.js";
import { errorMessage } from "../shared/errors.js";
import { numberSettings, requireEnv } from "../shared/env.js";

// The nightly chain, each step queued when the one before it finishes:
//   dispatch-job-syncs (3am) -> sync-{board}-jobs -> embed-jobs -> cleanse-data -> dispatch-match-scoring
//   -> score-matches
// And weekly: discover-companies (Saturday 10am); monthly: refresh-logos (the 1st, 5am).

export const SCHEDULE_TIME_ZONE = "Australia/Sydney";
// 3am happens exactly once every day in Sydney. 2am doesn't: the clocks skip it on the first Sunday of October, and pg-boss
// sends nothing for a time that never comes, so the whole night's sync, tagging and scoring didn't run.
export const NIGHTLY_CRON = "0 3 * * *";
export const WEEKLY_DISCOVERY_CRON = "0 10 * * 6"; // Saturday 10am
export const NIGHTLY_RECALIBRATION_CRON = "0 1 * * *"; // 1am: before the job sync, so the night's scoring uses it
export const MONTHLY_LOGOS_CRON = "0 5 1 * *"; // the 1st of the month, 5am

export const DISPATCH_JOB_SYNCS = "dispatch-job-syncs";
export const DISPATCH_SINGLETON_KEY = "dispatch-job-syncs";
// Embeds the contents and summaries of jobs ingest left without an embedding, when embedding them as they were saved
// failed.
export const EMBED_JOBS = "embed-jobs";
export const EMBED_SINGLETON_KEY = "embed-jobs";
// Queues no longer used, deleted at start (with any job still in them): embed-job-titles became embed-jobs when job
// titles stopped being embedded.
const RETIRED_QUEUES = ["embed-job-titles"];
export const CLEANSE_DATA = "cleanse-data";
export const CLEANSE_SINGLETON_KEY = "cleanse-data";
export const SCORE_MATCHES = "score-matches";
export const DISPATCH_MATCH_SCORING = "dispatch-match-scoring";
export const DISPATCH_SCORING_SINGLETON_KEY = "dispatch-match-scoring";

// One message per upload and this is a base message used to queue.
export const PARSE_RESUME = "parse-resume";

// On-demand priorty flag
export const ON_DEMAND_PRIORITY = 10;

// Weekly: finds new company boards in Common Crawl's newest snapshot and saves those with an Australian job.
export const DISCOVER_COMPANIES = "discover-companies";
export const DISCOVER_SINGLETON_KEY = "discover-companies";

// Nightly: retrains the match model from what users did (matching/retrainFromUsers.ts) and saves a new version when
// it makes no more mistakes than the one in use.
export const RECALIBRATE_MATCHING = "recalibrate-matching";
export const RECALIBRATE_SINGLETON_KEY = "recalibrate-matching";

// Monthly: each listed company's logo from its own site's icon (jobs/logos/refreshLogos.ts).
export const REFRESH_LOGOS = "refresh-logos";
export const LOGOS_SINGLETON_KEY = "refresh-logos";

// Board-specific Queues: one per job board, each fetches and saves its companies' jobs.
export const SYNC_JOBS_QUEUES: Record<JobBoard, string> = {
  greenhouse: "sync-greenhouse-jobs",
  lever: "sync-lever-jobs",
  ashby: "sync-ashby-jobs",
  workday: "sync-workday-jobs",
  workable: "sync-workable-jobs",
  teamtailor: "sync-teamtailor-jobs",
  bamboohr: "sync-bamboohr-jobs",
  smartrecruiters: "sync-smartrecruiters-jobs",
  rippling: "sync-rippling-jobs",
  jobadder: "sync-jobadder-jobs",
  pageup: "sync-pageup-jobs",
  oracle: "sync-oracle-jobs",
  prosple: "sync-prosple-jobs",
};

// Workers per sync queue to improve speed
const SYNC_CONCURRENCY: Partial<Record<JobBoard, number>> = {
  workday: 5,
  bamboohr: 5,
  teamtailor: 5,
};

// How many of a board's companies the worker syncs at once: SYNC_CONCURRENCY's, capped at max.
export function syncConcurrency(board: JobBoard, max: number | null = numberSettings.syncConcurrencyMax()): number {
  return Math.min(SYNC_CONCURRENCY[board] ?? 1, max ?? Infinity);
}

const HOUR = 60 * 60;

const DAY = 24 * HOUR;

type QueueSettings = Pick<Queue, "policy" | "retryLimit" | "retryDelay" | "expireInSeconds" | "deleteAfterSeconds" | "notify">;

export const QUEUE_SETTINGS: Record<string, QueueSettings> = {
  [DISPATCH_JOB_SYNCS]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: 15 * 60,
    expireInSeconds: 15 * 60,
  },
  ...Object.fromEntries(
    Object.values(SYNC_JOBS_QUEUES).map((queue) => [
      queue,
      {
        policy: "singleton",
        retryLimit: 1,
        retryDelay: 15 * 60,
        expireInSeconds: 2 * HOUR,
        // One job per company a night, read by nothing once it's done: two nights' are kept, not pg-boss's seven.
        deleteAfterSeconds: 2 * DAY,
      },
    ]),
  ),
  [EMBED_JOBS]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: 15 * 60,
    expireInSeconds: 2 * HOUR,
  },
  [CLEANSE_DATA]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: 15 * 60,
    expireInSeconds: 30 * 60,
  },
  [DISPATCH_MATCH_SCORING]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: 15 * 60,
    expireInSeconds: 15 * 60,
  },
  // A user may be watching a run (GET /matches/stream): a new one wakes an idle worker at once, and a failed one is
  // tried again soon.
  [SCORE_MATCHES]: {
    policy: "stately",
    retryLimit: 1,
    retryDelay: 5,
    expireInSeconds: 15 * 60,
    notify: true,
  },
  // A user waits on every parse: a new one wakes an idle worker straight away (LISTEN/NOTIFY, see WORKER_BOSS_OPTIONS)
  // instead of on its next poll, so the 50 parse workers can poll rarely.
  [PARSE_RESUME]: {
    policy: "stately",
    retryLimit: 2,
    retryDelay: 20,
    expireInSeconds: 15 * 60,
    notify: true,
  },
  [REFRESH_LOGOS]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: HOUR,
    expireInSeconds: 2 * HOUR,
  },
  [DISCOVER_COMPANIES]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: HOUR,
    expireInSeconds: 12 * HOUR,
  },
  [RECALIBRATE_MATCHING]: {
    policy: "exclusive",
    retryLimit: 1,
    retryDelay: 15 * 60,
    expireInSeconds: HOUR,
  },
};

// Production's DATABASE_URL is Supabase's session pooler, which keeps LISTEN (the transaction pooler wouldn't) and lets
// SESSION_POOLER_CLIENTS clients in at once across every process. The worker and the API stay SCRIPT_CLIENTS below
// it, so npm run migrate still gets in; at pg-boss's default pool of 10 a busy worker didn't.
export const SESSION_POOLER_CLIENTS = 15;
export const SCRIPT_CLIENTS = 2;

// The worker's pg-boss: it holds one LISTEN connection besides its pool, so a queue with notify wakes its idle workers
// at once; they still poll, every NOTIFY_POLLING_SECONDS, in case a notification is lost. Its pool only fetches and
// completes jobs, so it stays small and leaves the session pooler's room to scoring (SCORING_CONNECTIONS).
export const WORKER_BOSS_OPTIONS = { useListenNotify: true, max: 3 } as const;
// The API's pg-boss only sends jobs and reads their state: a small pool, no maintenance or scheduling.
export const API_BOSS_OPTIONS = { max: 2, supervise: false, schedule: false } as const;
export const NOTIFY_POLLING_SECONDS = 30;

// Starts everything
// options: e.g. a smaller pool and no maintenance for a process that only sends jobs.
export async function startBoss(options: Omit<ConstructorOptions, "connectionString"> = {}): Promise<PgBoss> {
  const [DATABASE_URL] = requireEnv("DATABASE_URL");

  const boss = new PgBoss({ connectionString: DATABASE_URL, ...options });
  boss.on("error", (err) => console.error("pg-boss error:", err));
  await boss.start();

  await deleteRetiredQueues(boss);
  for (const [name, { policy, ...options }] of Object.entries(QUEUE_SETTINGS)) {
    const existing = await boss.getQueue(name);
    if (!existing) {
      await boss.createQueue(name, { policy, ...options });
      continue;
    }
    // pg-boss can't change a queue's policy in place, and deleting the queue would drop its jobs.
    if (existing.policy !== policy) {
      await boss.stop({ graceful: false });
      throw new Error(
        `Queue "${name}" has policy "${existing.policy}" but QUEUE_SETTINGS says "${policy}". ` +
          `Delete the queue (boss.deleteQueue("${name}")) once it has no jobs you need, then start again.`,
      );
    }
    // A queue made when queues had heartbeats keeps its heartbeat until it's cleared: null clears it.
    const clearHeartbeat = existing.heartbeatSeconds ? ({ heartbeatSeconds: null } as unknown as Pick<Queue, "heartbeatSeconds">) : {};
    await boss.updateQueue(name, { ...options, ...clearHeartbeat });
  }

  return boss;
}

// Deletes the queues no longer used that are still there, and their jobs.
export async function deleteRetiredQueues(boss: Pick<PgBoss, "getQueue" | "deleteQueue">, names = RETIRED_QUEUES): Promise<void> {
  for (const name of names) if (await boss.getQueue(name)) await boss.deleteQueue(name);
}

// A user's resume is parsed one at a time, with at most one more waiting (stately, keyed by user), and the waiting one
// is always their newest upload: an upload made while one waits takes its place.
export async function queueResumeParse(boss: PgBoss, data: ParseResumeData, queue = PARSE_RESUME): Promise<void> {
  const id = await boss.send(queue, data, { singletonKey: `user:${data.userId}` });
  if (id === null) await replaceQueuedData(boss.getDb(), queue, `user:${data.userId}`, data);
}

// One scoring job a user, ahead of the nightly runs (ON_DEMAND_PRIORITY); a nightly job already waiting is moved ahead.
export async function queueMatchScoring(boss: PgBoss, userId: string, queue = SCORE_MATCHES): Promise<void> {
  const id = await boss.send(queue, { userId }, { singletonKey: scoringKey(userId), priority: ON_DEMAND_PRIORITY });
  if (id !== null) return;
  await raiseQueuedPriority(boss.getDb(), queue, scoringKey(userId), ON_DEMAND_PRIORITY);
}

export function scoringKey(userId: string): string {
  return `user:${userId}`;
}

export async function isScoring(boss: Pick<PgBoss, "getDb">, userId: string, queue = SCORE_MATCHES): Promise<boolean> {
  return (await countUnfinishedUserJobs(boss.getDb(), [queue], userId)) > 0;
}

// Whether the user's last scoring run failed: it threw on its last attempt, as a run that hit any error does.
export async function lastScoringFailed(boss: Pick<PgBoss, "getDb">, userId: string, queue = SCORE_MATCHES): Promise<boolean> {
  return newestUserJobFailed(boss.getDb(), queue, userId);
}

// Settles a sync job that has run its last attempt, then queues embed-jobs once no sync job is left unfinished. The job
// settles before counting so this works across workers: when the last two syncs finish together, whichever settles
// second sees the other settled. (Left to pg-boss, both would still be active when counted, and neither would queue it.)
export async function queueEmbeddingIfSyncsDone(
  boss: PgBoss,
  job: { name: string; id: string; retryCount: number },
  error: unknown,
  syncQueues: string[] = Object.values(SYNC_JOBS_QUEUES),
  embedQueue = EMBED_JOBS,
): Promise<boolean> {
  // The attempt, so a worker whose claim lapsed can't settle a newer attempt of the job.
  const attempt = { id: job.id, retryCount: job.retryCount };
  if (error === null) await boss.complete(job.name, attempt);
  else await boss.fail(job.name, attempt, { message: errorMessage(error) });
  if ((await countUnfinishedJobs(boss.getDb(), syncQueues)) > 0) return false;
  return queueNext(boss, embedQueue, EMBED_SINGLETON_KEY);
}

// Queues a step of the nightly chain unless it is already queued or running. Returns whether it was queued.
export async function queueNext(boss: PgBoss, queue: string, singletonKey: string): Promise<boolean> {
  const id = await boss.send(queue, {}, { singletonKey });
  console.log(id ? `Queued ${queue}` : `${queue} is already queued or running`);
  return id !== null;
}

export function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}

// Runs a nightly step, then queues the one after it, unless the step failed and will be retried. queueFollowing gets
// the step's error, or null when it succeeded.
export async function runStep(
  job: JobWithMetadata<unknown>,
  step: () => Promise<void>,
  queueFollowing: (error: unknown) => Promise<unknown>,
): Promise<void> {
  let error: unknown = null;
  try {
    await logFailure(job.name, step);
  } catch (err) {
    error = err;
    throw err;
  } finally {
    if (error === null || isLastAttempt(job)) {
      try {
        await queueFollowing(error);
      } catch (err) {
        console.error(`${job.name}: could not queue the next step:`, err);
      }
    }
  }
}

// Logs a failed job under its queue's name, then rethrows it so pg-boss retries it.
export async function logFailure(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`${name} failed:`, err);
    throw err;
  }
}
