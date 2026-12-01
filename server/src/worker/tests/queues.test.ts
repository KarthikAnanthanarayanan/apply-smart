import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PgBoss } from "pg-boss";
import { numberSettings } from "../../shared/env.js";
import {
  NIGHTLY_CRON,
  PARSE_RESUME,
  SCORE_MATCHES,
  QUEUE_SETTINGS,
  SCHEDULE_TIME_ZONE,
  WEEKLY_DISCOVERY_CRON,
  queueMatchScoring,
  queueTaggingIfSyncsDone,
} from "../queues.js";

describe("QUEUE_SETTINGS", () => {
  it("gives every queue a heartbeat shorter than its expiry, so a dead worker's job is retried soon", () => {
    for (const [name, settings] of Object.entries(QUEUE_SETTINGS)) {
      assert.ok(settings.heartbeatSeconds, `${name} has no heartbeat`);
      assert.ok(settings.heartbeatSeconds >= 10, `${name}: pg-boss needs at least 10s`);
      assert.ok(settings.heartbeatSeconds < settings.expireInSeconds!, `${name}: heartbeat not shorter than expiry`);
    }
  });
});

describe("Gemini steps' expiry", () => {
  it("outlasts a step's worst case, so pg-boss never starts it again while it's still running", () => {
    const geminiWorstMs = 4 * numberSettings.geminiRequestTimeoutMs() + (2_000 + 4_000 + 8_000) * 1.25;
    const extractionMs = 30_000;
    assert.ok(QUEUE_SETTINGS[PARSE_RESUME]!.expireInSeconds! * 1000 > geminiWorstMs + extractionMs);
    assert.ok(QUEUE_SETTINGS[SCORE_MATCHES]!.expireInSeconds! * 1000 > geminiWorstMs);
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

describe("schedules", () => {
  it("start at a local time that happens exactly once every day, daylight saving changes included", () => {
    for (const cron of [NIGHTLY_CRON, WEEKLY_DISCOVERY_CRON]) {
      const [minute, hour] = cron.split(" ").map(Number);
      const shown = timesShownPerDay(hour!, minute!, SCHEDULE_TIME_ZONE, Date.UTC(2026, 0, 1));
      // The first and last days are only partly covered.
      const wrong = [...shown].slice(1, -1).filter(([, count]) => count !== 1);
      assert.deepEqual(wrong, [], `${cron} is skipped or repeated on these days`);
    }
  });
});

// Two workers (two pg-boss instances) against the database, on throwaway queues that are deleted afterwards.
describe("queueTaggingIfSyncsDone", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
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

  const tagJobs = async () =>
    ((await bosses[0]!.getDb().executeSql("select count(*)::int as n from pgboss.job where name = $1", [tag])).rows[0] as { n: number }).n;

  it("queues tagging once when the last two syncs finish together on different workers", async () => {
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    // Each worker takes one job, so both are active before either finishes.
    const [[first], [second]] = [await bosses[0]!.fetch(sync), await bosses[1]!.fetch(sync)];
    assert.ok(first && second);
    await Promise.all([
      queueTaggingIfSyncsDone(bosses[0]!, { ...first, name: sync }, null, [sync], tag),
      queueTaggingIfSyncsDone(bosses[1]!, { ...second, name: sync }, new Error("board down"), [sync], tag),
    ]);
    assert.equal(await tagJobs(), 1);
  });

  it("waits while another sync is still running", async () => {
    await bosses[0]!.deleteAllJobs(tag);
    await bosses[0]!.insert(sync, [{ data: {} }, { data: {} }]);
    const [[first]] = [await bosses[0]!.fetch(sync)];
    assert.equal(await queueTaggingIfSyncsDone(bosses[0]!, { ...first!, name: sync }, null, [sync], tag), false);
    assert.equal(await tagJobs(), 0);
  });
});

describe("queueMatchScoring", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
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

  it("moves a user's nightly scoring job ahead when they confirm while it's still queued", async () => {
    await boss.send(queue, { userId: "u1" }, { singletonKey: "user:u1" });
    await queueMatchScoring(boss, "u1", queue);
    const { rows } = await boss.getDb().executeSql("select priority from pgboss.job where name = $1", [queue]);
    assert.deepEqual(rows, [{ priority: 10 }]);
  });
});
