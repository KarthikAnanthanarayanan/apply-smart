import type { JobWithMetadata } from "pg-boss";
import { loadScorableUsers } from "../../../database/queries/profiles.js";
import { pickActiveUsers } from "../matching/activeUsers.js";
import { ingestCompany, loadCompanies, type Company } from "../jobs/ingest/ingestJobs.js";
import { embedJobContents, embedJobSummaries } from "../ai/embeddings/embeddings.js";
import { cleanseData } from "../maintenance/cleanseData.js";
import { discoverCompanies } from "../jobs/discovery/discoverCompanies.js";
import { refreshLogos } from "../jobs/logos/refreshLogos.js";
import { logoStorageBytes } from "../../../database/queries/logos.js";
import { scoreAndTell } from "../matching/scoringEvents.js";
import { fillMissingSummaries } from "../matching/userRoles.js";
import { retrainFromUsers } from "../matching/retrainFromUsers.js";
import { parseResume } from "../resumes/parseResume.js";
import { warmReaders } from "../resumes/extractText.js";
import { PARSE_CONCURRENCY } from "../resumes/parseConcurrency.js";
import type { ParseResumeData } from "../resumes/resumes.js";
import { runOnDemand } from "../ai/llm/client/gate.js";
import {
  SYNC_JOBS_QUEUES,
  syncConcurrency,
  EMBED_JOBS,
  EMBED_SINGLETON_KEY,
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
  NIGHTLY_RECALIBRATION_CRON,
  RECALIBRATE_MATCHING,
  RECALIBRATE_SINGLETON_KEY,
  LOGOS_SINGLETON_KEY,
  MONTHLY_LOGOS_CRON,
  NIGHTLY_CRON,
  REFRESH_LOGOS,
  SCHEDULE_TIME_ZONE,
  WEEKLY_DISCOVERY_CRON,
  isLastAttempt,
  logFailure,
  queueNext,
  queueResumeParse,
  runStep,
  queueEmbeddingIfSyncsDone,
  scoringKey,
  startBoss,
  NOTIFY_POLLING_SECONDS,
  WORKER_BOSS_OPTIONS,
} from "./queues.js";
import type { JobBoard } from "../jobs/boards/shared/http.js";
import { checkSettings, numberSettings } from "../shared/env.js";
import { closeDatabasePool } from "../shared/database.js";

const INSERT_BATCH_SIZE = 500; // messages per pg-boss insert

checkSettings();
// WORKER_SCHEDULES=off (project/config/env/server/.env.local) keeps the nightly and weekly runs from starting by themselves, so a local
// worker never sends Gemini a whole night's work.
const schedulesOn = process.env.WORKER_SCHEDULES?.trim() !== "off";
const boss = await startBoss({ schedule: schedulesOn, ...WORKER_BOSS_OPTIONS });
if (!schedulesOn) console.log("WORKER_SCHEDULES=off: the nightly and weekly runs won't start on their own");

// The nightly chain starts at 3am; every later step is queued by the one before it.
await boss.schedule(DISPATCH_JOB_SYNCS, NIGHTLY_CRON, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: DISPATCH_SINGLETON_KEY });
await boss.schedule(DISCOVER_COMPANIES, WEEKLY_DISCOVERY_CRON, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: DISCOVER_SINGLETON_KEY });
await boss.schedule(
  RECALIBRATE_MATCHING,
  NIGHTLY_RECALIBRATION_CRON,
  {},
  { tz: SCHEDULE_TIME_ZONE, singletonKey: RECALIBRATE_SINGLETON_KEY },
);
await boss.schedule(REFRESH_LOGOS, MONTHLY_LOGOS_CRON, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: LOGOS_SINGLETON_KEY });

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
    if (queued === 0) await queueNext(boss, EMBED_JOBS, EMBED_SINGLETON_KEY);
  }),
);

// Workers per board queue as SYNC_CONCURRENCY says, at most SYNC_CONCURRENCY_MAX (per company per board)
for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [JobBoard, string][]) {
  const options = {
    includeMetadata: true,
    localConcurrency: syncConcurrency(board),
  } as const;
  await boss.work<Company, void, { includeMetadata: true }>(queue, options, async ([job]) => {
    const lastAttempt = isLastAttempt(job!);
    await runStep(
      job!,
      async () => {
        const errors = await ingestCompany(job!.data, lastAttempt);
        if (errors.length > 0) throw new Error(errors.join("\n"));
      },
      async (error) => {
        await queueEmbeddingIfSyncsDone(boss, job!, error);
      },
    );
  });
}

await boss.work(EMBED_JOBS, { includeMetadata: true }, async ([job]) => {
  // Cleansing follows even when some contents or summaries failed: they're tried again the next night.
  await runStep(
    job!,
    async () => {
      const contents = await embedJobContents();
      console.log(`Embedded ${contents.embedded}/${contents.missing} job contents ingest left without one, for ${contents.jobs} jobs`);
      const summaries = await embedJobSummaries();
      console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries ingest left without one, for ${summaries.jobs} jobs`);
      const errors = [...contents.errors, ...summaries.errors];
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
    () => queueNext(boss, DISPATCH_MATCH_SCORING, DISPATCH_SCORING_SINGLETON_KEY),
  );
});

// Queues one scoring run per active user by fanning out after dispatch message
await boss.work(DISPATCH_MATCH_SCORING, () =>
  logFailure(DISPATCH_MATCH_SCORING, async () => {
    const days = numberSettings.activeUserDays();
    const { active: userIds, inactive } = pickActiveUsers(await loadScorableUsers(), days);
    console.log(`Skipping ${inactive} users who haven't used the API in ${days} days`);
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
  }),
);

// A role whose summary isn't worked out (moved from profiles.wanted_roles by migration 0090, or not embedded when its
// user confirmed) gets it before any scoring run starts here, so runs stay SQL alone.
try {
  const filled = await fillMissingSummaries();
  if (filled.users > 0) console.log(`Worked out the role summaries of ${filled.users} users`);
  for (const error of filled.errors) console.error(`Working out role summaries: ${error}`);
} catch (err) {
  console.error("Working out role summaries failed:", err);
}

// Each run tells the API how it's going (matching/scoringEvents.ts), for users watching it.
const scoreMatchesJob = async ([job]: JobWithMetadata<{
  userId: string;
}>[]) => {
  await logFailure(job!.name, () => scoreAndTell({ userId: job!.data.userId, runId: job!.id, lastAttempt: isLastAttempt(job!) }));
};

// Two users scored at once from the whole queue, nightly runs included, and two more slots only for on-demand runs
// (a user confirming or editing their profile, ON_DEMAND_PRIORITY), so a nightly batch never makes them wait: at most
// four runs at once, sharing scoring's SCORING_CONNECTIONS. The queue runs one job a user at a time (stately).
await boss.work(SCORE_MATCHES, { includeMetadata: true, localConcurrency: 2 }, scoreMatchesJob);
await boss.work(SCORE_MATCHES, { includeMetadata: true, minPriority: ON_DEMAND_PRIORITY, localConcurrency: 2 }, scoreMatchesJob);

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

await boss.work(DISCOVER_COMPANIES, () =>
  logFailure(DISCOVER_COMPANIES, async () => {
    await discoverCompanies();
  }),
);

await boss.work(RECALIBRATE_MATCHING, () =>
  logFailure(RECALIBRATE_MATCHING, async () => {
    const result = await retrainFromUsers();
    console.log(`Recalibration: ${result.outcome}`);
    for (const line of result.details) console.log(`  ${line}`);
  }),
);

await boss.work(REFRESH_LOGOS, () =>
  logFailure(REFRESH_LOGOS, async () => {
    const run = await refreshLogos();
    const stored = await logoStorageBytes();
    console.log(
      `Logos: ${run.companies} companies checked, ${run.saved} new, ${run.unchanged} unchanged, ` +
        `${run.none} without a usable icon (${run.removed} taken away), ${run.errors.length} errors; ` +
        `${stored.files} files, ${stored.bytes} bytes stored`,
    );
    if (run.errors.length > 0) throw new Error(run.errors.join("\n"));
  }),
);

console.log(
  `Worker started: "${DISPATCH_JOB_SYNCS}" at 3am nightly, then syncs -> "${EMBED_JOBS}" -> "${CLEANSE_DATA}" -> "${DISPATCH_MATCH_SCORING}"; "${PARSE_RESUME}" on upload; "${RECALIBRATE_MATCHING}" at 1am nightly; "${DISCOVER_COMPANIES}" Saturdays at 10am; "${REFRESH_LOGOS}" on the 1st at 5am (${SCHEDULE_TIME_ZONE})`,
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
