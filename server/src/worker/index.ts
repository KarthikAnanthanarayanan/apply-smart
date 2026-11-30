import type { JobWithMetadata, PgBoss } from "pg-boss";
import { ingestCompany, loadCompanies, type Company } from "./ingest/ingestJobs.js";
import { standardiseTitles } from "./titles/standardiseTitles.js";
import { cleanseData } from "./cleanse/cleanseData.js";
import { discoverCompanies } from "./discover/discoverCompanies.js";
import { loadScorableUserIds, scoreMatches } from "./scoring/scoreMatches.js";
import { scoringKey } from "../resumes/confirmProfile.js";
import { parseResume } from "../resumes/parseResume.js";
import type { ParseResumeData } from "../resumes/resumes.js";
import { runOnDemand } from "../services/gemini/priority.js";
import {
  SYNC_JOBS_QUEUES,
  SYNC_CONCURRENCY,
  TAG_JOB_TITLES,
  TAG_SINGLETON_KEY,
  CLEANSE_DATA,
  CLEANSE_SINGLETON_KEY,
  SCORE_MATCHES,
  ON_DEMAND_PRIORITY,
  PARSE_RESUME,
  DISPATCH_MATCH_SCORING,
  DISPATCH_SCORING_SINGLETON_KEY,
  DISPATCH_JOB_SYNCS,
  DISPATCH_SINGLETON_KEY,
  DISCOVER_COMPANIES,
  DISCOVER_SINGLETON_KEY,
  startBoss,
} from "./queues.js";
import type { JobBoard } from "../services/ats/index.js";

const NIGHTLY_2AM = "0 2 * * *"; // CRON time for 2am every night.
const SATURDAY_10AM = "0 10 * * 6";
const INSERT_BATCH_SIZE = 500; // messages per pg-boss insert
const PARSE_CONCURRENCY = 3; // resumes parsed at once, each a different user's
// How long a finished sync stays excluded from the "are the syncs done?" check, which only has to outlast pg-boss
// marking it completed after its handler returns.
const FINISHED_SYNC_MEMORY_MS = 10 * 60 * 1000;

const boss = await startBoss();

// The nightly chain starts at 2am; every later step is queued by the one before it.
await boss.schedule(
  DISPATCH_JOB_SYNCS,
  NIGHTLY_2AM,
  {},
  { tz: "Australia/Sydney", singletonKey: DISPATCH_SINGLETON_KEY },
);
// Tagging used to run at a fixed 4am; the last company sync now queues it.
await boss.unschedule(TAG_JOB_TITLES);

await boss.schedule(
  DISCOVER_COMPANIES,
  SATURDAY_10AM,
  {},
  { tz: "Australia/Sydney", singletonKey: DISCOVER_SINGLETON_KEY },
);

// Reads the triggered message above and gets companies and puts them in job-specific queues.
await boss.work(DISPATCH_JOB_SYNCS, async () => {
  const companies = await loadCompanies();

  const byBoard = new Map<JobBoard, Company[]>();
  for (const company of companies) {
    const boardCompanies = byBoard.get(company.job_board) ?? [];
    boardCompanies.push(company);
    byBoard.set(company.job_board, boardCompanies);
  }

  // Queues each company in the required board queue in batches.
  let queued = 0;
  for (const [board, boardCompanies] of byBoard) {
    for (
      let start = 0;
      start < boardCompanies.length;
      start += INSERT_BATCH_SIZE
    ) {
      const ids = await boss.insert(
        SYNC_JOBS_QUEUES[board],
        boardCompanies
          .slice(start, start + INSERT_BATCH_SIZE)
          .map((company) => ({
            data: company,
            singletonKey: `company:${company.id}`, // per-company/board singleton key so same one isn't repeated concurrently.
          })),
        { returnId: true }, // without it insert resolves to null and the count below reads 0.
      );
      queued += ids?.length ?? 0;
    }
  }
  console.log(`Queued ${queued}/${companies.length} companies to sync`);
  // With no company to sync, nothing would queue tagging.
  if (queued === 0) await queueNext(TAG_JOB_TITLES, TAG_SINGLETON_KEY);
});

// Workers per board queue as SYNC_CONCURRENCY says, else one company at a time. When a company is done for the night
// (it succeeded, or failed with no retry left) and no other sync is waiting or running, tagging is queued.
for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [JobBoard, string][]) {
  const options = { includeMetadata: true, localConcurrency: SYNC_CONCURRENCY[board] ?? 1 } as const;
  await boss.work<Company, void, { includeMetadata: true }>(queue, options, async ([job]) => {
    const lastAttempt = isLastAttempt(job!);
    await runStep(job!, async () => {
      const errors = await ingestCompany(job!.data, lastAttempt);
      if (errors.length > 0) throw new Error(errors.join("\n"));
    }, () => queueTaggingIfSyncsDone(job!.id));
  });
}

await boss.work(TAG_JOB_TITLES, { includeMetadata: true }, async ([job]) => {
  // Cleansing follows even when some titles failed: they're tried again tomorrow.
  await runStep(job!, async () => {
    const errors = await standardiseTitles();
    if (errors.length > 0) throw new Error(errors.join("\n"));
  }, () => queueNext(CLEANSE_DATA, CLEANSE_SINGLETON_KEY));
});

await boss.work(CLEANSE_DATA, { includeMetadata: true }, async ([job]) => {
  // Scoring follows even when cleansing failed: every job tagged tonight can still be matched.
  await runStep(job!, async () => {
    await cleanseData();
  }, () => queueNext(DISPATCH_MATCH_SCORING, DISPATCH_SCORING_SINGLETON_KEY));
});

// Queues one scoring run per user. Each user's key allows one run active and one waiting, so a user already
// queued never gets a duplicate run.
await boss.work(DISPATCH_MATCH_SCORING, async () => {
  const userIds = await loadScorableUserIds();
  let queued = 0;
  for (let start = 0; start < userIds.length; start += INSERT_BATCH_SIZE) {
    const ids = await boss.insert(
      SCORE_MATCHES,
      userIds.slice(start, start + INSERT_BATCH_SIZE).map((userId) => ({
        data: { userId },
        singletonKey: scoringKey(userId),
      })),
      { returnId: true },
    );
    queued += ids?.length ?? 0;
  }
  console.log(`Queued ${queued}/${userIds.length} users in ${SCORE_MATCHES}`);
});

// Scoring runs a user is waiting on (queued by confirming a profile) have ON_DEMAND_PRIORITY: every worker takes
// them first, and the second worker takes nothing else, so one never waits behind the nightly runs.
const scoreMatchesJob = async ([job]: JobWithMetadata<{ userId: string }>[]) => {
  const run = async () => {
    const errors = await scoreMatches(job!.data.userId);
    if (errors.length > 0) throw new Error(errors.join("\n"));
  };
  try {
    await (job!.priority >= ON_DEMAND_PRIORITY ? runOnDemand(run) : run());
  } catch (err) {
    console.error(err);
    throw err;
  }
};
await boss.work(SCORE_MATCHES, { includeMetadata: true }, scoreMatchesJob);
await boss.work(SCORE_MATCHES, { includeMetadata: true, minPriority: ON_DEMAND_PRIORITY }, scoreMatchesJob);

// A user is waiting on every parse, so its Gemini request goes ahead of nightly work.
const parseOptions = { includeMetadata: true, localConcurrency: PARSE_CONCURRENCY } as const;
await boss.work<ParseResumeData, void, { includeMetadata: true }>(
  PARSE_RESUME,
  parseOptions,
  async ([job]) => {
    try {
      await runOnDemand(() => parseResume(boss, job!.data, isLastAttempt(job!)));
    } catch (err) {
      console.error(err);
      throw err;
    }
  },
);

await boss.work(DISCOVER_COMPANIES, async () => {
  try {
    await discoverCompanies();
  } catch (err) {
    console.error(err);
    throw err;
  }
});

console.log(
  `Worker started: "${DISPATCH_JOB_SYNCS}" at 2am nightly, then syncs -> "${TAG_JOB_TITLES}" -> "${CLEANSE_DATA}" -> "${DISPATCH_MATCH_SCORING}"; "${PARSE_RESUME}" on upload; "${DISCOVER_COMPANIES}" Saturdays at 10am (Australia/Sydney)`,
);

// Whether pg-boss won't retry the job if this attempt fails.
function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}

// Runs a step of the chain, logging its error (pg-boss only stores it on the job) and rethrowing it so pg-boss
// retries. queueFollowing runs once the step is done for the night: it succeeded, or failed with no retry left.
async function runStep(
  job: JobWithMetadata<unknown>,
  step: () => Promise<void>,
  queueFollowing: () => Promise<void>,
): Promise<void> {
  let failed = false;
  try {
    await step();
  } catch (err) {
    failed = true;
    console.error(err);
    throw err;
  } finally {
    if (!failed || isLastAttempt(job)) {
      try {
        await queueFollowing();
      } catch (err) {
        console.error(`${job.name}: could not queue the next step:`, err);
      }
    }
  }
}

async function queueNext(queue: string, singletonKey: string): Promise<void> {
  const id = await boss.send(queue, {}, { singletonKey });
  console.log(id ? `Queued ${queue}` : `${queue} is already queued or running`);
}

// Syncs that have finished for the night but that pg-boss may not have marked completed yet. Each finishing sync
// leaves out itself and every other one here, so when the last two finish at once at least one of them sees no
// other sync left. All sync workers run in this one process.
const finishedSyncs = new Set<string>();

async function queueTaggingIfSyncsDone(jobId: string): Promise<void> {
  finishedSyncs.add(jobId);
  setTimeout(() => finishedSyncs.delete(jobId), FINISHED_SYNC_MEMORY_MS).unref();
  const remaining = await countUnfinishedSyncs(boss, [...finishedSyncs]);
  if (remaining === 0) await queueNext(TAG_JOB_TITLES, TAG_SINGLETON_KEY);
}

// Sync messages still waiting (including those waiting to retry) or running, other than the given ones.
async function countUnfinishedSyncs(pgBoss: PgBoss, excludedIds: string[]): Promise<number> {
  const { rows } = await pgBoss.getDb().executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active') and not (id = any($2::uuid[]))`,
    [Object.values(SYNC_JOBS_QUEUES), excludedIds],
  );
  return (rows[0] as { count: number }).count;
}

// Graceful shutdown to stop the workers, db conns, timers.
let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, stopping pg-boss`);
  try {
    await boss.stop({ graceful: true });
  } catch (err) {
    console.error("pg-boss did not stop cleanly:", err);
    process.exitCode = 1;
  }
}

// OS stops for quick shutdown.
process.on("SIGINT", (signal) => void shutdown(signal));
process.on("SIGTERM", (signal) => void shutdown(signal));
