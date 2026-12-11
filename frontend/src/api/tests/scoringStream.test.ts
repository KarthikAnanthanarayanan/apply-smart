import { describe, expect, it } from "vitest";
import { parseEvents } from "../scoringStream";

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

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
