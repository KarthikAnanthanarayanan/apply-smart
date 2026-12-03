import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Match, MatchView } from "../../api/matches";
import type { ListState } from "../feed/useJobList";
import { useApplied } from "./useApplied";

const setApplied = vi.fn();
vi.mock("../../api/matches", () => ({ setApplied: (...args: unknown[]) => setApplied(...args) }));
vi.mock("../../lib/motion", () => ({ stillMotion: () => true, wait: () => Promise.resolve() }));

function match(jobId: string, appliedAt: string | null = null): Match {
  return {
    jobId,
    title: `Role ${jobId}`,
    company: "Acme",
    city: null,
    state: null,
    remote: false,
    location: null,
    applyUrl: "https://example.com",
    lastUpdated: "2026-12-01T00:00:00Z",
    matchScore: 80,
    reasons: [],
    checks: [],
    scoredAt: "2026-12-01T00:00:00Z",
    appliedAt,
  };
}

function setup(view: MatchView, items: Match[], counts = { open: 3, applied: 1 }) {
  const showToast = vi.fn();
  const hook = renderHook(() => {
    const [list, setList] = useState<ListState>({
      key: "k",
      items,
      nextCursor: null,
      total: null,
      counts,
      loading: false,
      error: "",
      retryAt: null,
    });
    return { list, applied: useApplied({ token: "t", view, list, setList, showToast }) };
  });
  return { ...hook, showToast };
}

const ids = (list: ListState) => list.items.map((item) => item.jobId);

describe("useApplied", () => {
  beforeEach(() => setApplied.mockReset());

  it("moves an applied match out of the open list, then offers an undo that puts it back in place", async () => {
    setApplied.mockResolvedValueOnce("2026-12-04T01:00:00Z").mockResolvedValueOnce(null);
    const { result, showToast } = setup("open", [match("a"), match("b"), match("c")]);
    await act(() => result.current.applied.markApplied(match("b")));
    expect(setApplied).toHaveBeenCalledWith("t", "b", true);
    expect(ids(result.current.list)).toEqual(["a", "c"]);
    expect(result.current.list.counts).toEqual({ open: 2, applied: 2 });
    expect(showToast).toHaveBeenCalledWith("Moved to Applied", expect.objectContaining({ label: "Undo" }));

    await act(async () => showToast.mock.calls[0]?.[1].run());
    expect(setApplied).toHaveBeenLastCalledWith("t", "b", false);
    expect(ids(result.current.list)).toEqual(["a", "b", "c"]);
    expect(result.current.list.counts).toEqual({ open: 3, applied: 1 });
  });

  it("puts the card back and says why when the request fails", async () => {
    setApplied.mockRejectedValueOnce(new Error("Network down"));
    const { result, showToast } = setup("open", [match("a"), match("b")]);
    await act(() => result.current.applied.markApplied(match("b")));
    await waitFor(() => expect(ids(result.current.list)).toEqual(["a", "b"]));
    expect(result.current.list.counts).toEqual({ open: 3, applied: 1 });
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("We couldn’t move that role"));
    expect(showToast).not.toHaveBeenCalledWith("Moved to Applied", expect.anything());
  });

  it("moves an applied role back to the user's matches", async () => {
    setApplied.mockResolvedValueOnce(null);
    const { result, showToast } = setup("applied", [match("x", "2026-12-04T01:00:00Z")]);
    await act(() => result.current.applied.moveBack(match("x", "2026-12-04T01:00:00Z")));
    expect(setApplied).toHaveBeenCalledWith("t", "x", false);
    expect(ids(result.current.list)).toEqual([]);
    expect(result.current.list.counts).toEqual({ open: 4, applied: 0 });
    expect(showToast).toHaveBeenCalledWith("Moved back to your matches", expect.objectContaining({ label: "Undo" }));
  });

  it("doesn't mark a match applied from the Applied list", async () => {
    const { result } = setup("applied", [match("x", "2026-12-04T01:00:00Z")]);
    await act(() => result.current.applied.markApplied(match("x")));
    expect(setApplied).not.toHaveBeenCalled();
  });
});
