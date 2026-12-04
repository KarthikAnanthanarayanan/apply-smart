import {
  DISCOVER_COMPANIES,
  DISCOVER_SINGLETON_KEY,
  DISPATCH_JOB_SYNCS,
  DISPATCH_MATCH_SCORING,
  DISPATCH_SCORING_SINGLETON_KEY,
  DISPATCH_SINGLETON_KEY,
  startBoss,
} from "../src/worker/queues.js";

// Queues a run now instead of waiting for its schedule. The worker (npm run worker) does the work.
//   npm run pipeline:run   the nightly chain: syncs -> tagging -> cleansing -> scoring
//   npm run discover:run   the weekly discovery of new companies
//   npm run scoring:run    the chain's last step alone: a scoring run for every active user
const RUNS = {
  pipeline: { queue: DISPATCH_JOB_SYNCS, singletonKey: DISPATCH_SINGLETON_KEY },
  discover: { queue: DISCOVER_COMPANIES, singletonKey: DISCOVER_SINGLETON_KEY },
  scoring: { queue: DISPATCH_MATCH_SCORING, singletonKey: DISPATCH_SCORING_SINGLETON_KEY },
};

async function main(): Promise<void> {
  const name = process.argv[2];
  if (name !== "pipeline" && name !== "discover" && name !== "scoring")
    throw new Error(`Usage: tsx scripts/queueRun.ts pipeline|discover|scoring, got "${name}"`);
  const { queue, singletonKey } = RUNS[name];

  // It only sends one job: a small pool, no maintenance or scheduling, as the API runs it.
  const boss = await startBoss({ max: 1, supervise: false, schedule: false });
  try {
    const jobId = await boss.send(queue, {}, { singletonKey });
    console.log(
      jobId ? `Queued ${queue} (job ${jobId}), the worker will pick it up` : `${queue} is already queued or running, nothing queued`,
    );
  } finally {
    await boss.stop({ graceful: true });
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
