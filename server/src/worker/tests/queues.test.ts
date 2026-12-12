import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PgBoss } from "pg-boss";
import { settings } from "../../shared/env.js";
import { SCORING_CONNECTIONS } from "../../shared/database.js";
import {
  API_BOSS_OPTIONS,
  PARSE_RESUME,
  SCORE_MATCHES,
  QUEUE_SETTINGS,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SYNC_JOBS_QUEUES,
  NOTIFY_POLLING_SECONDS,
  SCRIPT_CLIENTS,
  SESSION_POOLER_CLIENTS,
  WORKER_BOSS_OPTIONS,
  isScoring,
  queueForUser,
  queueEmbeddingIfSyncsDone,
  runStep,
  scoreIfStale,
} from "../queues.js";
import type { JobWithMetadata } from "pg-boss";
import { newestUserJobFailed } from "../../../../database/queries/pgboss.js";

describe("Gemini steps' expiry", () => {
  it("outlasts a step's worst case, so pg-boss never starts it again while it's still running", () => {
    const geminiWorstMs = 4 * settings.geminiRequestTimeoutMs + (2_000 + 4_000 + 8_000) * 1.25;
    const extractionMs = 30_000;
    assert.ok(QUEUE_SETTINGS[PARSE_RESUME]!.expireInSeconds! * 1000 > geminiWorstMs + extractionMs);
    assert.ok(QUEUE_SETTINGS[SCORE_MATCHES]!.expireInSeconds! * 1000 > geminiWorstMs);
  });
});

describe("finished jobs kept", () => {
  it("are two days of sync jobs, while a user's scoring runs keep pg-boss's default for lastScoringFailed", () => {
    for (const queue of Object.values(SYNC_JOBS_QUEUES)) assert.equal(QUEUE_SETTINGS[queue]!.deleteAfterSeconds, 2 * 24 * 60 * 60);
    assert.equal(QUEUE_SETTINGS[SCORE_MATCHES]!.deleteAfterSeconds, undefined);
  });
});

// How many instants on each local date in timeZone show hour:minute, over the two years from start.
function timesShownPerDay(hour: number, minute: number, timeZone: string, start: number): Map<string, number> {
  const format = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const shown = new Map<string, number>();
  for (let time = start; time < start + 2 * 366 * 24 * 60 * 60_000; time += 60_000) {
    const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, part.value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    shown.set(date, (shown.get(date) ?? 0) + (Number(parts.hour) === hour && Number(parts.minute) === minute ? 1 : 0));
  }
  return shown;
}

describe("connections", () => {
  it("leave room under the session pooler's limit for a script beside the worker and the API", () => {
    const worker = WORKER_BOSS_OPTIONS.max + 1 + SCORING_CONNECTIONS; // pg-boss's pool and LISTEN, scoring's pool
    const api = API_BOSS_OPTIONS.max + 1; // pg-boss's pool, the scoring events LISTEN
    assert.ok(worker + api <= SESSION_POOLER_CLIENTS - SCRIPT_CLIENTS, `${worker} + ${api}`);
  });
});

describe("schedules", () => {
  it("start at a local time that happens exactly once every day, daylight saving changes included", () => {
    for (const cron of Object.values(SCHEDULES)) {
      const [minute, hour] = cron.split(" ").map(Number);
      const shown = timesShownPerDay(hour!, minute!, SCHEDULE_TIME_ZONE, Date.UTC(2026, 0, 1));
      // The first and last days are only partly covered.
      const wrong = [...shown].slice(1, -1).filter(([, count]) => count !== 1);
      assert.deepEqual(wrong, [], `${cron} is skipped or repeated on these days`);
    }
  });
});

// How many jobs of this name pg-boss holds.
async function jobCount(boss: PgBoss, name: string) {
  return ((await boss.getDb().executeSql("select count(*)::int as n from pgboss.job where name = $1", [name])).rows[0] as { n: number }).n;
}

// Two workers (two pg-boss instances) against the database, on throwaway queues that are deleted afterwards.
describe("queueEmbeddingIfSyncsDone", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const suffix = randomUUID().slice(0, 8);
  const sync = `test-sync-${suffix}`;
  const tag = `test-tag-${suffix}`;
  const bosses: PgBoss[] = [];

  before(async () => {
    for (let i = 0; i < 2; i++) {
      const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
      boss.on("error", () => {});
      await boss.start();
      bosses.push(boss);
    }
    // No retries, so a failed attempt is its last, as when the worker calls this after a failure.
    await bosses[0]!.createQueue(sync, { policy: "standard", retryLimit: 0 });
    await bosses[0]!.createQueue(tag, { policy: "exclusive" });
  });

  after(async () => {
    for (const queue of [sync, tag]) await bosses[0]!.deleteQueue(queue);
    for (const boss of bosses) await boss.stop({ graceful: false });
  });

  it("queues embedding once when the last two syncs finish together on different workers", async () => {
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    // Each worker takes one job, so both are active before either finishes.
    const [[first], [second]] = [await bosses[0]!.fetch(sync), await bosses[1]!.fetch(sync)];
    assert.ok(first && second);
    await Promise.all([
      queueEmbeddingIfSyncsDone(bosses[0]!, { ...first, name: sync }, null, [sync], tag),
      queueEmbeddingIfSyncsDone(bosses[1]!, { ...second, name: sync }, new Error("board down"), [sync], tag),
    ]);
    assert.equal(await jobCount(bosses[0]!, tag), 1);
  });

  it("waits while another sync is still running", async () => {
    await bosses[0]!.deleteAllJobs(tag);
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    const [[first]] = [await bosses[0]!.fetch(sync)];
    assert.equal(await queueEmbeddingIfSyncsDone(bosses[0]!, { ...first!, name: sync }, null, [sync], tag), false);
    assert.equal(await jobCount(bosses[0]!, tag), 0);
  });
});

describe("a parse queued", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("wakes an idle parse worker at once through LISTEN/NOTIFY, long before its next poll", async () => {
    assert.equal(QUEUE_SETTINGS[PARSE_RESUME]!.notify, true);
    const options = { connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false } as const;
    const worker = new PgBoss({ ...options, ...WORKER_BOSS_OPTIONS });
    const api = new PgBoss(options); // the API sends without listening, as the API's pg-boss does
    const queue = `test-parse-${randomUUID().slice(0, 8)}`;
    for (const boss of [worker, api]) {
      boss.on("error", () => {});
      await boss.start();
    }
    try {
      const { policy, ...settings } = QUEUE_SETTINGS[PARSE_RESUME]!;
      await worker.createQueue(queue, { policy, ...settings });
      let sentAt = 0;
      const picked = new Promise<number>((resolve) =>
        worker.work(
          queue,
          { pollingIntervalSeconds: 30, notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS, localConcurrency: 3 },
          async () => {
            resolve(Date.now() - sentAt);
          },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 1500)); // the workers' first fetch finds nothing; they wait
      sentAt = Date.now();
      await api.send(queue, {});
      const waited = await picked;
      assert.ok(waited < 1500, `picked up after ${waited}ms`);
    } finally {
      await worker.deleteQueue(queue).catch(() => {});
      for (const boss of [worker, api]) await boss.stop({ graceful: false });
    }
  });
});

function setJobState(boss: PgBoss, jobId: string | null, state: string) {
  return boss.getDb().executeSql("update pgboss.job set state = $2::pgboss.job_state where id = $1", [jobId, state]);
}

describe("queueForUser, scoring", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const queue = `test-score-${randomUUID().slice(0, 8)}`;
  let boss: PgBoss;

  before(async () => {
    boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
    boss.on("error", () => {});
    await boss.start();
    await boss.createQueue(queue, { policy: "stately" });
  });

  after(async () => {
    await boss.deleteQueue(queue);
    await boss.stop({ graceful: false });
  });

  it("turns a waiting incremental run into a full one when the user confirms", async () => {
    await boss.send(queue, { userId: "u1", incremental: true }, { singletonKey: "user:u1" });
    await queueForUser(boss, queue, { userId: "u1" });
    const { rows } = await boss.getDb().executeSql("select data from pgboss.job where name = $1 and data->>'userId' = 'u1'", [queue]);
    assert.deepEqual(rows, [{ data: { userId: "u1" } }]);
  });

  it("starts a run straight away, and keeps one waiting run when the user saves again", async () => {
    await queueForUser(boss, queue, { userId: "u4" });
    await queueForUser(boss, queue, { userId: "u4" });
    const { rows } = await boss
      .getDb()
      .executeSql("select start_after <= now() as now from pgboss.job where name = $1 and data->>'userId' = 'u4'", [queue]);
    assert.deepEqual(rows, [{ now: true }]);
  });

  it("says a user is being scored while their job is queued or running, and not once it's done", async () => {
    const id = await boss.send(queue, { userId: "u2" }, { singletonKey: "user:u2" });
    assert.equal(await isScoring(boss, "u2", queue), true);
    assert.equal(await isScoring(boss, "u3", queue), false);
    await boss.getDb().executeSql("update pgboss.job set state = 'active' where id = $1", [id]);
    assert.equal(await isScoring(boss, "u2", queue), true);
    await boss.getDb().executeSql("update pgboss.job set state = 'completed' where id = $1", [id]);
    assert.equal(await isScoring(boss, "u2", queue), false);
  });

  it("says a user's last run failed only while their newest job is the failed one", async () => {
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "no run yet");
    const first = await boss.send(queue, { userId: "u5" }, { singletonKey: "user:u5" });
    await setJobState(boss, first, "failed");
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), true);
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u6"), false, "another user's failure");
    const second = await boss.send(queue, { userId: "u5" }, { singletonKey: "user:u5" });
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "a run queued after it");
    await setJobState(boss, second, "completed");
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "a run that finished after it");
  });
});

// The data of a user's jobs in the queue.
async function userJobs(boss: PgBoss, queue: string, userId: string) {
  return (await boss.getDb().executeSql("select data from pgboss.job where name = $1 and data->>'userId' = $2", [queue, userId])).rows;
}

describe("scoreIfStale", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const queue = `test-stale-${randomUUID().slice(0, 8)}`;
  let boss: PgBoss;

  before(async () => {
    boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
    boss.on("error", () => {});
    await boss.start();
    await boss.createQueue(queue, { policy: QUEUE_SETTINGS[SCORE_MATCHES]!.policy });
  });

  after(async () => {
    await boss.deleteQueue(queue);
    await boss.stop({ graceful: false });
  });

  it("queues an incremental run for a user whose matches are stale", async () => {
    assert.equal(await scoreIfStale(boss, "s1", async () => true, queue), true);
    assert.deepEqual(await userJobs(boss, queue, "s1"), [{ data: { userId: "s1", incremental: true } }]);
  });

  it("queues nothing for a user whose matches are up to date", async () => {
    assert.equal(await scoreIfStale(boss, "s2", async () => false, queue), false);
    assert.deepEqual(await userJobs(boss, queue, "s2"), []);
  });

  it("queues one run however many tabs open at once, and none while one is queued or going", async () => {
    let checked = 0;
    assert.deepEqual(await Promise.all([1, 2, 3].map(() => scoreIfStale(boss, "s3", async () => (checked++, true), queue))), [
      true,
      true,
      true,
    ]);
    assert.equal((await userJobs(boss, queue, "s3")).length, 1);
    const before = checked;
    assert.equal(await scoreIfStale(boss, "s3", async () => (checked++, true), queue), true);
    assert.equal(checked, before, "a run already queued isn't checked again");
    assert.equal((await userJobs(boss, queue, "s3")).length, 1);
  });
});

function attempt(retryCount: number) {
  return { name: "embed-jobs", retryCount, retryLimit: 1 } as JobWithMetadata<unknown>;
}

async function quietly(run: () => Promise<void>) {
  const error = console.error;
  console.error = () => {};
  try {
    await run();
  } finally {
    console.error = error;
  }
}

describe("runStep", () => {
  it("queues the next step after the step succeeds", async () => {
    const queued: unknown[] = [];
    await runStep(
      attempt(0),
      async () => {},
      async (error) => queued.push(error),
    );
    assert.deepEqual(queued, [null]);
  });

  it("rethrows a failure with a retry left, so pg-boss retries it, and queues nothing", async () => {
    const queued: unknown[] = [];
    await quietly(() =>
      assert.rejects(
        runStep(
          attempt(0),
          async () => {
            throw new Error("Gemini 503");
          },
          async (error) => queued.push(error),
        ),
        /Gemini 503/,
      ),
    );
    assert.deepEqual(queued, []);
  });

  it("queues the next step with the error when the last attempt fails, and still rethrows it", async () => {
    const queued: unknown[] = [];
    await quietly(() =>
      assert.rejects(
        runStep(
          attempt(1),
          async () => {
            throw new Error("Gemini 503");
          },
          async (error) => queued.push(error),
        ),
        /Gemini 503/,
      ),
    );
    assert.equal(queued.length, 1);
    assert.match(String(queued[0]), /Gemini 503/);
  });

  it("finishes the step when the next one can't be queued", async () => {
    await quietly(() =>
      runStep(
        attempt(0),
        async () => {},
        async () => {
          throw new Error("database down");
        },
      ),
    );
  });
});

// The n of each job, sorted.
function sortedNs(jobs: { data: object }[]) {
  return jobs.map((job) => (job.data as { n: number }).n).sort();
}

// However many workers poll and however many jobs each takes at once, a user is scored, or has a resume parsed, once at
// a time: their next job waits until the running one is done, retries included, while other users' run.
describe("one job a user at a time", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  for (const real of [SCORE_MATCHES, PARSE_RESUME]) {
    it(`in ${real}`, async () => {
      const queue = `test-once-${randomUUID().slice(0, 8)}`;
      const options = { connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false } as const;
      const workers = [new PgBoss(options), new PgBoss(options)];
      for (const boss of workers) {
        boss.on("error", () => {});
        await boss.start();
      }
      const [first, second] = workers as [PgBoss, PgBoss];
      const { policy, retryLimit } = QUEUE_SETTINGS[real]!;
      await first.createQueue(queue, { policy, retryLimit, retryDelay: 0 });
      try {
        const running = await first.send(queue, { n: 1 }, { singletonKey: "user:a" });
        assert.deepEqual(sortedNs(await first.fetch(queue, { batchSize: 5 })), [1]);
        await first.send(queue, { n: 2 }, { singletonKey: "user:a" });
        await first.send(queue, { n: 3 }, { singletonKey: "user:b" });
        assert.deepEqual(sortedNs(await second.fetch(queue, { batchSize: 5 })), [3], "user a's second job waits");

        await first.fail(queue, running!, new Error("try again"));
        const next = await second.fetch(queue, { batchSize: 5 });
        assert.equal(next.length, 1, "the retry and the waiting job don't run together");
        assert.deepEqual(await first.fetch(queue, { batchSize: 5 }), []);
      } finally {
        await first.deleteQueue(queue);
        for (const boss of workers) await boss.stop({ graceful: false });
      }
    });
  }
});

describe("queueForUser, parsing", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("runs only the user's newest upload next: one sent while another waits takes its place", async () => {
    const queue = `test-parse-newest-${randomUUID().slice(0, 8)}`;
    const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
    boss.on("error", () => {});
    await boss.start();
    const { policy } = QUEUE_SETTINGS[PARSE_RESUME]!;
    await boss.createQueue(queue, { policy });
    try {
      await queueForUser(boss, queue, { userId: "u1", resumeId: "first" });
      await boss.fetch(queue);
      for (const resumeId of ["second", "third", "fourth"]) await queueForUser(boss, queue, { userId: "u1", resumeId });
      const { rows } = await boss
        .getDb()
        .executeSql("select data->>'resumeId' as resume from pgboss.job where name = $1 and state = 'created'", [queue]);
      assert.deepEqual(rows, [{ resume: "fourth" }]);
    } finally {
      await boss.deleteQueue(queue);
      await boss.stop({ graceful: false });
    }
  });
});
