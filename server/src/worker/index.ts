import { ingestCompany, loadCompanies, type Company } from "../jobs/ingest/ingestJobs.js";
import {
  embedJobContents,
  embedJobSummaries,
  embedTitles,
  jobContentEmbeddingDeps,
  jobSummaryEmbeddingDeps,
  titleEmbeddingDeps,
} from "../ai/embeddings/embeddings.js";
import { embedByBatch } from "../ai/llm/client/embed.js";
import { cleanseData } from "../maintenance/cleanseData.js";
import { discoverCompanies } from "../jobs/discovery/discoverCompanies.js";
import { scoreAndTell } from "../matching/scoringEvents.js";
import { fillMissingSummaries } from "../matching/userRoles.js";
import { retrainFromUsers } from "../matching/retrainFromUsers.js";
import { parseResume } from "../resumes/parseResume.js";
import { warmReaders } from "../resumes/extractText.js";
import { PARSE_CONCURRENCY } from "../resumes/parseConcurrency.js";
import type { ParseResumeData } from "../resumes/resumes.js";
import { runOnDemand } from "../ai/llm/client/gate.js";
import {
  CLEANSE_DATA,
  DISCOVER_COMPANIES,
  DISPATCH_JOB_SYNCS,
  EMBED_JOBS,
  NOTIFY_POLLING_SECONDS,
  PARSE_RESUME,
  RECALIBRATE_MATCHING,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SCORE_MATCHES,
  SYNC_JOBS_QUEUES,
  WORKER_BOSS_OPTIONS,
  isLastAttempt,
  logFailure,
  queueEmbeddingIfSyncsDone,
  queueNext,
  queueResumeParse,
  runStep,
  startBoss,
  syncConcurrency,
} from "./queues.js";
import type { JobBoard } from "../jobs/boards/shared/http.js";
import { checkSettings } from "../shared/env.js";
import { closeDatabasePool } from "../shared/database.js";

const INSERT_BATCH_SIZE = 500; // messages per pg-boss insert

checkSettings();
// WORKER_SCHEDULES=off (project/config/env/server/.env.local) keeps the nightly and weekly runs from starting by themselves, so a local
// worker never sends Gemini a whole night's work.
const schedulesOn = process.env.WORKER_SCHEDULES?.trim() !== "off";
const boss = await startBoss({ schedule: schedulesOn, ...WORKER_BOSS_OPTIONS });
if (!schedulesOn) console.log("WORKER_SCHEDULES=off: the nightly and weekly runs won't start on their own");

// The nightly chain starts at 3am; every later step is queued by the one before it.
for (const [queue, cron] of Object.entries(SCHEDULES))
  await boss.schedule(queue, cron, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: queue });

// Reads the triggered message above and gets companies and puts them in job-specific queues.
await boss.work(DISPATCH_JOB_SYNCS, () =>
  logFailure(DISPATCH_JOB_SYNCS, async () => {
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
      for (let start = 0; start < boardCompanies.length; start += INSERT_BATCH_SIZE) {
        const ids = await boss.insert(
          SYNC_JOBS_QUEUES[board],
          boardCompanies.slice(start, start + INSERT_BATCH_SIZE).map((company) => ({
            data: company,
            singletonKey: `company:${company.id}`, // per-company/board singleton key so same one isn't repeated concurrently.
          })),
          { returnId: true }, // without it insert resolves to null and the count below reads 0.
        );
        queued += ids?.length ?? 0;
      }
    }
    console.log(`Queued ${queued}/${companies.length} companies to sync`);
    if (queued === 0) await queueNext(boss, EMBED_JOBS);
  }),
);

// Workers per board queue as SYNC_CONCURRENCY says, at most SYNC_CONCURRENCY_MAX (per company per board)
for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [JobBoard, string][]) {
  const options = { includeMetadata: true, localConcurrency: syncConcurrency(board) } as const;
  await boss.work<Company, void, { includeMetadata: true }>(queue, options, ([job]) =>
    runStep(
      job!,
      async () => {
        const errors = await ingestCompany(job!.data, isLastAttempt(job!));
        if (errors.length > 0) throw new Error(errors.join("\n"));
      },
      (error) => queueEmbeddingIfSyncsDone(boss, job!, error),
    ),
  );
}

await boss.work(EMBED_JOBS, { includeMetadata: true }, async ([job]) => {
  // Cleansing follows even when some contents, summaries or titles failed: they're tried again the next night.
  await runStep(
    job!,
    async () => {
      // Nightly, everything ingest saved is embedded through the Batch API at half the price (embedByBatch).
      const contents = await embedJobContents(null, { ...jobContentEmbeddingDeps, embed: embedByBatch }, { page: 2000, batch: true });
      console.log(`Embedded ${contents.embedded}/${contents.missing} job contents ingest left without one, for ${contents.jobs} jobs`);
      const summaries = await embedJobSummaries(null, { ...jobSummaryEmbeddingDeps, embed: embedByBatch }, { page: 5000, batch: true });
      console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries ingest left without one, for ${summaries.jobs} jobs`);
      const titles = await embedTitles(null, { ...titleEmbeddingDeps, embed: embedByBatch }, 5000);
      console.log(`Embedded ${titles.embedded} job titles ingest left without one`);
      const errors = [...contents.errors, ...summaries.errors, ...titles.errors];
      if (errors.length > 0) throw new Error(errors.join("\n"));
    },
    () => queueNext(boss, CLEANSE_DATA),
  );
});

// The last step of the nightly chain: users are scored when they next open the app (worker/queues.ts scoreIfStale).
await boss.work(CLEANSE_DATA, () => logFailure(CLEANSE_DATA, cleanseData));

// A role whose summary isn't worked out (moved from profiles.wanted_roles by migration 0090, cleared by 0101 when
// summaries changed, or not embedded when its user confirmed) gets it before any scoring run starts here, so runs stay SQL alone.
try {
  const filled = await fillMissingSummaries();
  if (filled.users > 0) console.log(`Worked out the role summaries of ${filled.users} users`);
  for (const error of filled.errors) console.error(`Working out role summaries: ${error}`);
} catch (err) {
  console.error("Working out role summaries failed:", err);
}

// Each run tells the API how it's going (matching/scoringEvents.ts), for users watching it.
// At most four users scored at once, sharing scoring's SCORING_CONNECTIONS; the queue runs one job a user at a time
// (stately).
const scoreOptions = { includeMetadata: true, localConcurrency: 4 } as const;
await boss.work<{ userId: string; incremental?: boolean }, void, { includeMetadata: true }>(SCORE_MATCHES, scoreOptions, async ([job]) => {
  const { userId, incremental } = job!.data;
  await logFailure(job!.name, () => scoreAndTell({ userId, incremental, runId: job!.id, lastAttempt: isLastAttempt(job!) }));
});

// A user is waiting on every parse, so its Gemini request goes ahead of nightly work; the resume readers start now, so
// the first uploads don't wait for one.
warmReaders();
const parseOptions = {
  includeMetadata: true,
  localConcurrency: PARSE_CONCURRENCY,
  notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS,
} as const;
await boss.work<ParseResumeData, void, { includeMetadata: true }>(PARSE_RESUME, parseOptions, async ([job]) => {
  await logFailure(job!.name, () => runOnDemand(() => parseResume((data) => queueResumeParse(boss, data), job!.data, isLastAttempt(job!))));
});

await boss.work(DISCOVER_COMPANIES, () => logFailure(DISCOVER_COMPANIES, discoverCompanies));

await boss.work(RECALIBRATE_MATCHING, () =>
  logFailure(RECALIBRATE_MATCHING, async () => {
    const result = await retrainFromUsers();
    console.log(`Recalibration: ${result.outcome}`);
    for (const line of result.details) console.log(`  ${line}`);
  }),
);

console.log(
  `Worker started: "${DISPATCH_JOB_SYNCS}" at 3am nightly, then syncs -> "${EMBED_JOBS}" -> "${CLEANSE_DATA}"; "${SCORE_MATCHES}" on a profile change or a stale open; "${PARSE_RESUME}" on upload; "${RECALIBRATE_MATCHING}" at 1am nightly; "${DISCOVER_COMPANIES}" Saturdays at 10am (${SCHEDULE_TIME_ZONE})`,
);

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
  await closeDatabasePool().catch((err) => console.error("The database pool did not close cleanly:", err));
}

// OS stops for quick shutdown.
process.on("SIGINT", (signal) => void shutdown(signal));
process.on("SIGTERM", (signal) => void shutdown(signal));
