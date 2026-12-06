import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../client";
import { sse, streamOf } from "../../../project/tests/support/stream";
import { parseEvents, readScoringStream, type ScoringEvent } from "../scoringStream";

afterEach(() => vi.unstubAllGlobals());

const MATCH = { jobId: "j1", title: "Analyst", matchScore: 80 };

describe("parseEvents", () => {
  it("reads whole events and keeps the unfinished tail", () => {
    const { events, rest } = parseEvents(`${sse("progress", { scored: 10, total: 40, found: 2 })}event: matches\ndata: {"mat`);
    expect(events).toEqual([{ type: "progress", scored: 10, total: 40, found: 2 }]);
    expect(rest).toBe('event: matches\ndata: {"mat');
  });

  it("takes CRLF line ends, joined data lines and comments, and skips what it doesn't know", () => {
    const text =
      ': keep-alive\r\n\r\nevent: done\r\ndata: {"counts":\r\ndata: {"yours":3,"more":9,"applied":1}}\r\n\r\nevent: odd\ndata: {}\n\nevent: progress\ndata: not json\n\n';
    expect(parseEvents(text).events).toEqual([{ type: "done", counts: { yours: 3, more: 9, applied: 1 } }]);
  });

  it("gives a failed run a calm sentence even when the server sends none", () => {
    expect(parseEvents(sse("failed", {})).events[0]).toEqual({ type: "failed", error: expect.stringContaining("couldn’t finish scoring") });
    expect(parseEvents(sse("failed", { error: "Scoring stopped." })).events[0]).toEqual({ type: "failed", error: "Scoring stopped." });
  });
});

describe("readScoringStream", () => {
  const read = async (body: ReadableStream<Uint8Array>, status = 200) => {
    const fetchMock = vi.fn(async () => new Response(body, { status }));
    vi.stubGlobal("fetch", fetchMock);
    const events: ScoringEvent[] = [];
    const end = await readScoringStream("tok", (e) => events.push(e), new AbortController().signal);
    return { end, events, fetchMock };
  };

  it("sends the token and hands over each event as it arrives, events split across chunks included", async () => {
    const whole = sse("progress", { scored: 5, total: 10, found: 1 }) + sse("matches", { matches: [MATCH] });
    const { end, events, fetchMock } = await read(
      streamOf([whole.slice(0, 30), whole.slice(30), sse("done", { counts: { yours: 1, more: 0, applied: 0 } })]),
    );
    expect(end).toBe("finished");
    expect(events.map((e) => e.type)).toEqual(["progress", "matches", "done"]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/matches/stream");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("ends the run on failed", async () => {
    const { end, events } = await read(
      streamOf([sse("failed", { error: "Scoring stopped." }), sse("progress", { scored: 1, total: 2, found: 0 })]),
    );
    expect(end).toBe("finished");
    expect(events).toEqual([{ type: "failed", error: "Scoring stopped." }]);
  });

  it("says the connection dropped when it closes or breaks before the run ends", async () => {
    expect((await read(streamOf([sse("progress", { scored: 1, total: 2, found: 0 })]))).end).toBe("dropped");
    expect((await read(streamOf([sse("progress", { scored: 1, total: 2, found: 0 }), "drop"]))).end).toBe("dropped");
    expect((await read(streamOf([]), 502)).end).toBe("dropped");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("offline"))),
    );
    expect(await readScoringStream("tok", () => undefined, new AbortController().signal)).toBe("dropped");
  });

  it("throws the server's sentence when the stream is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Sign in again." }), { status: 401 })),
    );
    const err = await readScoringStream("tok", () => undefined, new AbortController().signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "Sign in again.", status: 401 });
  });
});
