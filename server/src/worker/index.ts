import type { JobWithMetadata } from "pg-boss";
import { loadScorableUsers } from "../../../database/queries/profiles.js";
import { pickActiveUsers } from "../matching/activeUsers.js";
import {
  ingestCompany,
  loadCompanies,
  type Company,
} from "../jobs/ingest/ingestJobs.js";
import { standardiseTitles } from "../titles/standardiseTitles.js";
import { embedMissing } from "../ai/embeddings/embedMissing.js";
import { cleanseData } from "../maintenance/cleanseData.js";
import { discoverCompanies } from "../jobs/discovery/discoverCompanies.js";
import { scoreMatches } from "../matching/scoreMatches.js";
import { parseResume } from "../resumes/parseResume.js";
import type { ParseResumeData } from "../resumes/resumes.js";
import { runOnDemand } from "../ai/llm/client/gate.js";
import { generationPausedUntil } from "../ai/llm/client/generate.js";
import { backgroundUsedToday } from "../ai/llm/client/dailyQuota.js";
import { generationRequestsByStep, runAsStep } from "../ai/llm/client/usage.js";
import { NightlyReport, type SettledScoring } from "./nightlyReport.js";
import {
  SYNC_JOBS_QUEUES,
  SYNC_CONCURRENCY,
  TAG_JOB_TITLES,
  TAG_SINGLETON_KEY,
  CLEANSE_DATA,
  CLEANSE_SINGLETON_KEY,
  EMBED_MISSING,
  EMBED_SINGLETON_KEY,
  SCORE_MATCHES,
  ON_DEMAND_PRIORITY,
  PARSE_RESUME,
  DISPATCH_MATCH_SCORING,
  DISPATCH_SCORING_SINGLETON_KEY,
  DISPATCH_JOB_SYNCS,
  DISPATCH_SINGLETON_KEY,
  DISCOVER_COMPANIES,
  DISCOVER_SINGLETON_KEY,
  NIGHTLY_CRON,
  SCHEDULE_TIME_ZONE,
  WEEKLY_DISCOVERY_CRON,
  queueNext,
  queueResumeParse,
  queueTaggingIfSyncsDone,
  scoringKey,
  startBoss,
} from "./queues.js";
import type { JobBoard } from "../jobs/boards/shared/http.js";
import { checkSettings, numberSettings } from "../shared/env.js";

const INSERT_BATCH_SIZE = 500; // messages per pg-boss insert
const PARSE_CONCURRENCY = 3; // resumes parsed at once, each a different user's

checkSettings();
const boss = await startBoss();
const nightlyReport = new NightlyReport(
  generationRequestsByStep,
  () => backgroundUsedToday("generation"),
  () => numberSettings.geminiGenerateBackgroundRequestsPerDay(),
);

// The nightly chain starts at 3am; every later step is queued by the one before it.
await boss.schedule(
  DISPATCH_JOB_SYNCS,
  NIGHTLY_CRON,
  {},
  { tz: SCHEDULE_TIME_ZONE, singletonKey: DISPATCH_SINGLETON_KEY },
);
await boss.schedule(
  DISCOVER_COMPANIES,
  WEEKLY_DISCOVERY_CRON,
  {},
  { tz: SCHEDULE_TIME_ZONE, singletonKey: DISCOVER_SINGLETON_KEY },
);

// Reads the triggered message above and gets companies and puts them in job-specific queues.
await boss.work(DISPATCH_JOB_SYNCS, () =>
  logFailure(DISPATCH_JOB_SYNCS, async () => {
    nightlyReport.start();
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
    if (queued === 0) await queueNext(boss, TAG_JOB_TITLES, TAG_SINGLETON_KEY);
  }),
);

// Workers per board queue as SYNC_CONCURRENCY says! (per company per board)
for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [
  JobBoard,
  string,
][]) {
  const options = {
    includeMetadata: true,
    localConcurrency: SYNC_CONCURRENCY[board] ?? 1,
  } as const;
  await boss.work<Company, void, { includeMetadata: true }>(
    queue,
    options,
    async ([job]) => {
      const lastAttempt = isLastAttempt(job!);
      await runStep(
        job!,
        async () => {
          const errors = await ingestCompany(job!.data, lastAttempt);
          if (errors.length > 0) throw new Error(errors.join("\n"));
        },
        async (error) => {
          await queueTaggingIfSyncsDone(boss, job!, error);
        },
      );
    },
  );
}

await boss.work(TAG_JOB_TITLES, { includeMetadata: true }, async ([job]) => {
  // Cleansing follows even when some titles failed: they're tried again tomorrow naturally (tonight)
  await runStep(
    job!,
    async () => {
      const errors = await runAsStep(TAG_JOB_TITLES, standardiseTitles);
      if (errors.length > 0) throw new Error(errors.join("\n"));
    },
    () => queueNext(boss, CLEANSE_DATA, CLEANSE_SINGLETON_KEY),
  );
});

await boss.work(CLEANSE_DATA, { includeMetadata: true }, async ([job]) => {
  // Scoring follows even when cleansing failed: every job tagged tonight can still be matched.
  await runStep(
    job!,
    async () => {
      await cleanseData();
    },
    () => queueNext(boss, EMBED_MISSING, EMBED_SINGLETON_KEY),
  );
});

// Scoring follows even when embedding failed: jobs without an embedding are still found by title.
await boss.work(EMBED_MISSING, { includeMetadata: true }, async ([job]) => {
  await runStep(
    job!,
    () => embedMissing(),
    () =>
      queueNext(boss, DISPATCH_MATCH_SCORING, DISPATCH_SCORING_SINGLETON_KEY),
  );
});

// Queues one scoring run per active user by fanning out after dispatch message
await boss.work(DISPATCH_MATCH_SCORING, () =>
  logFailure(DISPATCH_MATCH_SCORING, async () => {
    const pausedUntil = generationPausedUntil();
    if (pausedUntil !== null) {
      console.log(
        `Generation is used up for the day: nightly scoring waits for the next run (${new Date(pausedUntil).toISOString()})`,
      );
      nightlyReport.scoringPaused();
      return;
    }
    const days = numberSettings.activeUserDays();
    const { active: userIds, inactive } = pickActiveUsers(
      await loadScorableUsers(),
      days,
    );
    console.log(
      `Skipping ${inactive} users who haven't used the API in ${days} days`,
    );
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
    nightlyReport.scoringDispatched(queued, inactive);
  }),
);

// On demand queue connection (user facing, whole differnet pipeline)
const scoreMatchesJob = async ([job]: JobWithMetadata<{
  userId: string;
}>[]) => {
  const onDemand = job!.priority >= ON_DEMAND_PRIORITY;
  let settled: SettledScoring = "failed";
  const run = async () => {
    const { outcome, errors } = await scoreMatches(job!.data.userId);
    if (errors.length > 0) throw new Error(errors.join("\n"));
    settled = outcome;
  };
  try {
    await logFailure(
      job!.name,
      () => (onDemand ? runOnDemand(run) : runAsStep(SCORE_MATCHES, run)), // set it to on-demand so its on the frontlines
    );
  } finally {
    // A nightly run that failed and will be retried isn't counted until its retry settles.
    if (!onDemand && (settled !== "failed" || isLastAttempt(job!)))
      nightlyReport.scoringSettled(settled);
  }
};

// HELPERS

await boss.work(SCORE_MATCHES, { includeMetadata: true }, scoreMatchesJob);
await boss.work(
  SCORE_MATCHES,
  { includeMetadata: true, minPriority: ON_DEMAND_PRIORITY },
  scoreMatchesJob,
);

// A user is waiting on every parse, so its Gemini request goes ahead of nightly work.
const parseOptions = {
  includeMetadata: true,
  localConcurrency: PARSE_CONCURRENCY,
} as const;
await boss.work<ParseResumeData, void, { includeMetadata: true }>(
  PARSE_RESUME,
  parseOptions,
  async ([job]) => {
    await logFailure(job!.name, () =>
      runOnDemand(() =>
        parseResume(
          (data) => queueResumeParse(boss, data),
          job!.data,
          isLastAttempt(job!),
        ),
      ),
    );
  },
);

await boss.work(DISCOVER_COMPANIES, () =>
  logFailure(DISCOVER_COMPANIES, async () => {
    await discoverCompanies();
  }),
);

console.log(
  `Worker started: "${DISPATCH_JOB_SYNCS}" at 3am nightly, then syncs -> "${TAG_JOB_TITLES}" -> "${CLEANSE_DATA}" -> "${EMBED_MISSING}" -> "${DISPATCH_MATCH_SCORING}"; "${PARSE_RESUME}" on upload; "${DISCOVER_COMPANIES}" Saturdays at 10am (${SCHEDULE_TIME_ZONE})`,
);

function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}

// Runs a nightly step, then queues the one after it, unless the step failed and will be retried. queueFollowing gets
// the step's error, or null when it succeeded.
async function runStep(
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
async function logFailure(
  name: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`${name} failed:`, err);
    throw err;
  }
}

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
