import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Match } from "../../matching/listMatches.js";
import type { ScoringEvent } from "../../matching/scoringEvents.js";
import { createApp } from "../app.js";
import { addressReader } from "../clientAddress.js";
import { RUN_FAILED, ScoringRelay, type ScoringStreamDeps } from "../scoringStream.js";

const COUNTS = { yours: 260, more: 640, applied: 2 };
const TIMING = { progressMs: 250, checkMs: 50, keepAliveMs: 60_000 };

// A card per job id; job "j<n>" scores 100 - n, so a lower n is better.
const card = (jobId: string) => ({ jobId, matchScore: 100 - Number(jobId.slice(1)) }) as Match;
const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `j${from + i}`);

// An event as the worker sends it, for alice's run-1 unless it says otherwise.
type Sent = ScoringEvent extends infer E
  ? E extends ScoringEvent
    ? Omit<E, "userId" | "runId"> & { runId?: string; userId?: string }
    : never
  : never;

function setup(over: Partial<ScoringStreamDeps> = {}) {
  const relay = new ScoringRelay();
  const loads: string[][] = [];
  let scoring = true;
  let failed = false;
  const scoringDeps: ScoringStreamDeps = {
    runs: relay,
    isScoring: async () => scoring,
    lastRunFailed: async () => failed,
    matchCards: async (_userId, jobIds) => {
      loads.push(jobIds);
      return jobIds.map(card).sort((a, b) => b.matchScore! - a.matchScore!);
    },
    countMatchViews: async () => COUNTS,
    timing: TIMING,
    ...over,
  };
  const app = createApp({
    userIdFromToken: async (token) => (token === "alice-token" ? "alice" : null),
    recordActivity: () => {},
    loadResumeStatus: async () => null,
    uploadResume: async () => ({ ok: true, resumeId: "r", status: "parsing" }),
    confirmProfile: async () => ({ ok: true, unmappedRoles: [], errors: [] }),
    listMatches: async () => ({ ok: true, matches: [], nextCursor: null, counts: COUNTS }),
    listOtherJobs: async () => ({ ok: true, jobs: [], nextCursor: null, total: null }),
    setApplied: async () => undefined,
    topUpYours: async () => {},
    feedback: { seen: async () => 0, applied: async () => {} },
    loadProfile: async () => ({ profile: null, matches: 0, scoring: false, shortlist: 0 }),
    scoring: scoringDeps,
    listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, total: 0 }),
    loadStats: async () => ({ jobs: 3, employers: 2, workModes: [], employmentTypes: [] }),
    clientAddress: addressReader(0),
  });
  const send = (event: Sent) => relay.handle({ userId: "alice", runId: "run-1", ...event } as ScoringEvent);
  return {
    relay,
    loads,
    send,
    end: (didFail = false) => {
      scoring = false;
      failed = didFail;
    },
    open: (token = "alice-token") => app.request("/api/v1/matches/stream", { headers: { authorization: `Bearer ${token}` } }),
  };
}

interface Received {
  event: string;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  at: number;
}

// Reads the stream's events as they arrive, until it closes; onEvent can act on each.
async function readAll(res: Response, onEvent: (event: Received, all: Received[]) => unknown = () => {}): Promise<Received[]> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: Received[] = [];
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return events;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event) continue;
      const received = { event, data: JSON.parse(data!), at: Date.now() };
      events.push(received);
      await onEvent(received, events);
    }
  }
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const shape = (events: Received[]) =>
  events.map((e) => (e.event === "matches" ? `matches ${e.data.matches.map((m: Match) => m.jobId).join(",")}` : e.event));

describe("GET /api/v1/matches/stream", () => {
  it("needs a token", async () => {
    const res = await setup().open("forged");
    assert.equal(res.status, 401);
  });

  it("sends done with the counts straight away when no run is going", async () => {
    const s = setup();
    s.end();
    const res = await s.open();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /^text\/event-stream/);
    assert.equal(res.headers.get("content-encoding"), null, "not gzipped, so each event arrives as it's sent");
    assert.deepEqual(await readAll(res).then((events) => events.map((e) => [e.event, e.data])), [["done", { counts: COUNTS }]]);
  });

  it("streams a run: progress, the best 30 first, the rest as saved, best first in each event, then done and closes", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    s.send({ kind: "progress", scored: 0, total: 900, found: 0 });
    s.send({ kind: "saved", jobIds: ids(0, 30).reverse() });
    s.send({ kind: "progress", scored: 900, total: 900, found: 30 });
    s.send({ kind: "saved", jobIds: ids(30, 35) });
    s.send({ kind: "progress", scored: 900, total: 900, found: 35 });
    s.send({ kind: "done" });
    s.end();
    const events = await readAll(res);
    assert.deepEqual(
      shape(events),
      ["progress", `matches ${ids(0, 30).join(",")}`, `matches ${ids(30, 35).join(",")}`, "done"],
      "done doesn't wait for the throttled progress",
    );
    assert.deepEqual(events[0]!.data, { scored: 0, total: 900, found: 0 });
    assert.deepEqual(events[3]!.data, { counts: COUNTS });
  });

  it("sends the run's last progress before done once 250ms have passed", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    s.send({ kind: "progress", scored: 0, total: 900, found: 0 });
    s.send({ kind: "progress", scored: 900, total: 900, found: 250 });
    await tick(300);
    s.send({ kind: "done" });
    s.end();
    const events = await readAll(res);
    assert.deepEqual(
      events.map((e) => [e.event, e.data.scored]),
      [
        ["progress", 0],
        ["progress", 900],
        ["done", undefined],
      ],
    );
  });

  it("sends progress at most every 250ms", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    const sending = (async () => {
      for (let scored = 0; scored <= 1000; scored += 50) {
        s.send({ kind: "progress", scored, total: 1000, found: scored / 10 });
        await tick(20);
      }
      s.send({ kind: "done" });
      s.end();
    })();
    const events = await readAll(res);
    await sending;
    const progress = events.filter((e) => e.event === "progress");
    assert.ok(progress.length >= 2 && progress.length <= 4, `${progress.length} progress events in about 420ms`);
    for (let i = 1; i < progress.length; i++) assert.ok(progress[i]!.at - progress[i - 1]!.at >= 240, "250ms apart");
    assert.ok(
      progress.every((e, i) => i === 0 || e.data.scored > progress[i - 1]!.data.scored),
      "the latest progress each time",
    );
    assert.equal(events.at(-1)!.event, "done");
  });

  it("gives a stream joining a run going its progress and the matches saved so far, then the rest live, each once", async () => {
    const s = setup();
    s.send({ kind: "progress", scored: 0, total: 900, found: 0 });
    s.send({ kind: "saved", jobIds: ids(0, 30) });
    s.send({ kind: "saved", jobIds: ids(30, 40) });
    s.send({ kind: "progress", scored: 900, total: 900, found: 40 });
    const res = await s.open();
    const events = await readAll(res, async (_event, all) => {
      if (all.length !== 2) return;
      s.send({ kind: "saved", jobIds: [...ids(35, 40), ...ids(40, 45)] }); // a retry saving some again
      s.send({ kind: "done" });
      s.end();
    });
    assert.deepEqual(shape(events), ["progress", `matches ${ids(0, 40).join(",")}`, `matches ${ids(40, 45).join(",")}`, "done"]);
    assert.deepEqual(events[0]!.data, { scored: 900, total: 900, found: 40 });
    assert.deepEqual(s.loads.at(-1), ids(40, 45), "only the new matches' cards are loaded");
  });

  it("sends a calm sentence when the run fails, and closes", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    s.send({ kind: "progress", scored: 0, total: 900, found: 0 });
    s.send({ kind: "failed" });
    s.end(true);
    const events = await readAll(res);
    assert.deepEqual(shape(events), ["progress", "failed"]);
    assert.deepEqual(events[1]!.data, { error: RUN_FAILED });
    assert.doesNotMatch(RUN_FAILED, /error|exception|statement|timeout/i);
  });

  it("ends by pg-boss's account when the run's last event never comes", async () => {
    for (const failed of [false, true]) {
      const s = setup();
      const res = await s.open();
      await tick(20);
      s.send({ kind: "progress", scored: 0, total: 900, found: 0 });
      s.end(failed);
      assert.deepEqual(shape(await readAll(res)), ["progress", failed ? "failed" : "done"]);
    }
  });

  it("only hears its own user's run", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    s.send({ userId: "bob", kind: "saved", jobIds: ids(0, 5) });
    s.send({ userId: "bob", kind: "done" });
    s.send({ kind: "saved", jobIds: ids(5, 6) });
    s.send({ kind: "done" });
    s.end();
    assert.deepEqual(shape(await readAll(res)), ["matches j5", "done"]);
  });

  it("stops listening when the client goes", async () => {
    const s = setup();
    const res = await s.open();
    await tick(20);
    await res.body!.cancel();
    await tick(20);
    s.send({ kind: "saved", jobIds: ids(0, 1) });
    await tick(20);
    assert.deepEqual(s.loads, [], "nothing is loaded for a stream that's gone");
  });
});

describe("ScoringRelay", () => {
  it("keeps the running run's progress and saved matches, starts afresh on a new run, and forgets a finished one", () => {
    const relay = new ScoringRelay();
    relay.handle({ userId: "u", runId: "a", kind: "progress", scored: 0, total: 10, found: 0 });
    relay.handle({ userId: "u", runId: "a", kind: "saved", jobIds: ["x", "y"] });
    assert.deepEqual(relay.current("u"), {
      runId: "a",
      progress: { scored: 0, total: 10, found: 0 },
      saved: ["x", "y"],
      heardAt: relay.current("u")!.heardAt,
    });
    relay.handle({ userId: "u", runId: "b", kind: "saved", jobIds: ["z"] });
    assert.deepEqual([relay.current("u")!.runId, relay.current("u")!.progress, relay.current("u")!.saved], ["b", null, ["z"]]);
    relay.handle({ userId: "u", runId: "b", kind: "done" });
    assert.equal(relay.current("u"), null);
    assert.equal(relay.current("nobody"), null);
  });

  it("forgets a run not heard from in 30 minutes", () => {
    let now = 0;
    const relay = new ScoringRelay(() => now);
    relay.handle({ userId: "u", runId: "a", kind: "saved", jobIds: ["x"] });
    now = 31 * 60_000;
    relay.handle({ userId: "v", runId: "b", kind: "saved", jobIds: ["y"] });
    assert.equal(relay.current("u"), null);
    assert.ok(relay.current("v"));
  });

  it("passes each event to the user's listeners until they unsubscribe", () => {
    const relay = new ScoringRelay();
    const heard: string[] = [];
    const stop = relay.subscribe("u", (event) => heard.push(event.kind));
    relay.subscribe("v", () => heard.push("wrong user"));
    relay.handle({ userId: "u", runId: "a", kind: "saved", jobIds: [] });
    stop();
    relay.handle({ userId: "u", runId: "a", kind: "done" });
    assert.deepEqual(heard, ["saved"]);
  });
});
