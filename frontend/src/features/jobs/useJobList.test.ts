import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Match } from "../../api/matches";
import { fetchMatches } from "../../api/matches";
import { useJobList } from "./useJobList";

vi.mock("../../api/matches", () => ({ fetchMatches: vi.fn(), fetchOtherJobs: vi.fn() }));

const match = (jobId: string) => ({ jobId, title: jobId, matchScore: 80 }) as unknown as Match;
const page = (...ids: string[]) => ({ matches: ids.map(match), nextCursor: null, counts: { yours: ids.length, applied: 0 } });

describe("useJobList", () => {
  beforeEach(() => vi.mocked(fetchMatches).mockReset());

  it("keeps the rows up while a refresh loads, where a reload empties the list first", async () => {
    vi.mocked(fetchMatches).mockResolvedValueOnce(page("a", "b") as never);
    const { result } = renderHook(() => useJobList({ enabled: true, ready: true, token: "t", userId: "u", q: "", tab: "yours" }));
    await waitFor(() => expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a", "b"]));

    let land!: (value: unknown) => void;
    vi.mocked(fetchMatches).mockReturnValueOnce(new Promise((resolve) => (land = resolve)) as never);
    let refreshed!: Promise<void>;
    act(() => {
      refreshed = result.current.refresh();
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a", "b"]);
    await act(async () => {
      land(page("c", "a", "b"));
      await refreshed;
    });
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["c", "a", "b"]);
    expect(result.current.loading).toBe(false);

    vi.mocked(fetchMatches).mockReturnValueOnce(new Promise(() => {}) as never);
    act(() => result.current.reload());
    expect(result.current.list.items).toEqual([]);
  });
});
