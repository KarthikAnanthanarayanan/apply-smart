import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Match } from "../../../api/matches";
import { sse, streamOf } from "../../../../project/tests/support/stream";
import { FIRST_SCREEN, useLiveScoring } from "../useLiveScoring";

afterEach(() => vi.unstubAllGlobals());

const match = (jobId: string, matchScore: number) => ({ jobId, title: jobId, matchScore }) as Match;
const COUNTS = { yours: 3, more: 10, applied: 0 };

// Each request to the stream gets the next of these bodies (or a refusal).
function serve(...bodies: ((string | "drop")[] | Response)[]) {
  const fetchMock = vi.fn(async () => {
    const next = bodies.shift() ?? [];
    return next instanceof Response ? next : new Response(streamOf(next), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// renders: the released cards' ids at every render, so a test sees each step however late it looks.
function setup() {
  const onDone = vi.fn();
  const onFailed = vi.fn();
  const renders: string[][] = [];
  const hook = renderHook(() => {
    const live = useLiveScoring({ token: "tok", onDone, onFailed });
    if (live.released.length !== renders.at(-1)?.length) renders.push(live.released.map((m) => m.jobId));
    return live;
  });
  return { hook, onDone, onFailed, renders };
}

describe("useLiveScoring", () => {
  it("follows the run: progress for the status card, the cards one at a time best first, done once they're all out", async () => {
    serve([
      sse("progress", { scored: 0, total: 40, found: 0 }),
      sse("matches", { matches: [match("b", 70), match("a", 90)] }),
      sse("progress", { scored: 40, total: 40, found: 3 }),
      sse("matches", { matches: [match("c", 40)] }),
      sse("done", { counts: COUNTS }),
    ]);
    const { hook, onDone, onFailed, renders } = setup();
    act(() => hook.result.current.start());
    expect(hook.result.current.running).toBe(true);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(COUNTS));
    await waitFor(() => expect(hook.result.current.running).toBe(false)); // the render after onDone
    expect(renders).toEqual([[], ["a"], ["a", "b"], ["a", "b", "c"]]); // one at a time, the best first
    expect(hook.result.current.progress).toEqual({ scored: 40, total: 40, found: 3 });
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("brings the first screen in a few cards at a time, then everything below it at once", async () => {
    const all = Array.from({ length: 250 }, (_, i) => match(`j${i}`, 100 - i * 0.2));
    serve([
      sse("matches", { matches: all.slice(0, FIRST_SCREEN) }),
      sse("matches", { matches: all.slice(FIRST_SCREEN) }),
      sse("done", { counts: COUNTS }),
    ]);
    const { hook, onDone, renders } = setup();
    act(() => hook.result.current.start());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(hook.result.current.released.map((m) => m.jobId)).toEqual(all.map((m) => m.jobId));
    const sizes = renders.map((ids) => ids.length);
    const firstScreen = sizes.filter((size) => size > 0 && size <= FIRST_SCREEN);
    expect(firstScreen.length).toBeGreaterThan(1); // the first screen isn't all at once
    expect(sizes.filter((size) => size > FIRST_SCREEN)).toEqual([250]); // the rest in one step
  });

  it("opens the stream only once the profile it follows is saved, and not at all if the save fails", async () => {
    const fetchMock = serve([sse("done", { counts: COUNTS })]);
    const { hook, onDone } = setup();
    let saved!: () => void;
    act(() => hook.result.current.start(new Promise<void>((resolve) => (saved = resolve))));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => saved());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(COUNTS));

    const failing = setup();
    const refused = Promise.reject(new Error("no"));
    refused.catch(() => undefined);
    act(() => failing.hook.result.current.start(refused));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("opens the stream again when the connection drops, without showing a card twice", async () => {
    const fetchMock = serve(
      [sse("progress", { scored: 10, total: 40, found: 1 }), sse("matches", { matches: [match("a", 90)] }), "drop"],
      [
        sse("progress", { scored: 20, total: 40, found: 2 }),
        sse("matches", { matches: [match("a", 90), match("b", 70)] }), // the matches saved so far, then the rest live
        sse("done", { counts: COUNTS }),
      ],
    );
    const { hook, onDone, onFailed } = setup();
    act(() => hook.result.current.start());
    await waitFor(() => expect(onDone).toHaveBeenCalled(), { timeout: 3000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(hook.result.current.released.map((m) => m.jobId)).toEqual(["a", "b"]);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("ends calmly when the run fails, or the stream is refused", async () => {
    serve([sse("progress", { scored: 1, total: 4, found: 0 }), sse("failed", { error: "Scoring stopped." })]);
    const failed = setup();
    act(() => failed.hook.result.current.start());
    await waitFor(() => expect(failed.onFailed).toHaveBeenCalledWith("Scoring stopped."));
    expect(failed.hook.result.current.running).toBe(false);
    expect(failed.onDone).not.toHaveBeenCalled();

    serve(new Response(JSON.stringify({ error: "Sign in again." }), { status: 401 }));
    const refused = setup();
    act(() => refused.hook.result.current.resume());
    await waitFor(() => expect(refused.onFailed).toHaveBeenCalledWith("Sign in again."));
  });

  it("stops following when stopped", async () => {
    serve([sse("progress", { scored: 1, total: 4, found: 0 })]);
    const { hook, onDone, onFailed } = setup();
    act(() => hook.result.current.start());
    await waitFor(() => expect(hook.result.current.progress.total).toBe(4));
    act(() => hook.result.current.stop());
    expect(hook.result.current.running).toBe(false);
    expect(hook.result.current.progress).toEqual({ scored: 0, total: 0, found: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onDone).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });
});
