import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJobs, type Job } from "../../../api/jobs";
import { fetchMatches, fetchOtherJobs, type Match } from "../../../api/matches";
import { NO_FILTERS, type Filters } from "../filters";
import { useJobList, type Tab } from "../useJobList";

vi.mock("../../../api/matches", () => ({ fetchMatches: vi.fn(), fetchOtherJobs: vi.fn() }));
vi.mock("../../../api/jobs", async (actual) => ({ ...(await actual<object>()), fetchJobs: vi.fn() }));

const match = (jobId: string, matchScore = 80) => ({ jobId, title: jobId, company: null, matchScore }) as unknown as Match;
const job = (jobId: string, title = jobId, location: string | null = null) =>
  ({ jobId, title, company: "Acme", postedAt: null, location }) as unknown as Job;
const counts = { yours: 2, more: 5, applied: 0 };
const page = (...ids: string[]) => ({ matches: ids.map((id) => match(id)), nextCursor: null, counts });

function signedIn(tab: Tab, query = "", q = "", filters: Filters = NO_FILTERS) {
  return { enabled: true, ready: true, token: "t", userId: "u", tab, query, q, filters };
}

describe("useJobList", () => {
  beforeEach(() => {
    vi.mocked(fetchMatches).mockReset();
    vi.mocked(fetchOtherJobs).mockReset();
    vi.mocked(fetchJobs).mockReset();
    localStorage.clear();
  });

  it("asks for 30 jobs first, loads the other tabs after, and switches to them without asking again", async () => {
    vi.mocked(fetchMatches).mockImplementation(async (_t, _p, view) => (view === "yours" ? page("a", "b") : page()) as never);
    vi.mocked(fetchOtherJobs).mockResolvedValue({ jobs: [job("m")], nextCursor: null });
    const { result, rerender } = renderHook((props) => useJobList(props), { initialProps: signedIn("yours") });
    await waitFor(() => expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a", "b"]));
    expect(vi.mocked(fetchMatches).mock.calls[0]![1].get("limit")).toBe("30");
    expect(result.current.counts).toEqual({ yours: 2, more: 5, clicked: 0 });
    await waitFor(() => expect(fetchOtherJobs).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetchMatches).toHaveBeenCalledTimes(2));
    rerender(signedIn("more"));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["m"]);
    expect(result.current.list.loading).toBe(false);
    expect(fetchOtherJobs).toHaveBeenCalledTimes(1);
  });

  it("filters the rows already here as words are typed, then shows the server's answer", async () => {
    vi.mocked(fetchJobs).mockResolvedValueOnce({ jobs: [job("1", "Data Analyst"), job("2", "Nurse")], nextCursor: "c", total: 900 });
    const visitor = (query: string, q: string) => ({
      enabled: true,
      ready: false,
      token: null,
      userId: null,
      tab: "more" as Tab,
      query,
      q,
      filters: NO_FILTERS,
    });
    const { result, rerender } = renderHook((props) => useJobList(props), { initialProps: visitor("", "") });
    await waitFor(() => expect(result.current.list.items).toHaveLength(2));
    expect(result.current.counts).toEqual({ yours: 0, more: 900, clicked: 0 });
    let land!: (value: unknown) => void;
    vi.mocked(fetchJobs).mockReturnValueOnce(new Promise((resolve) => (land = resolve)) as never);
    rerender(visitor("data", ""));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["1"]);
    rerender(visitor("data", "data"));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["1"]);
    await act(async () => land({ jobs: [job("1", "Data Analyst"), job("3", "Data Engineer")], nextCursor: null, total: 2 }));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["1", "3"]);
    expect(result.current.counts!.more).toBe(900);
  });

  it("keeps the rows up while a refresh loads, where a reload empties the list first", async () => {
    vi.mocked(fetchMatches).mockResolvedValue(page("a", "b") as never);
    vi.mocked(fetchOtherJobs).mockResolvedValue({ jobs: [], nextCursor: null });
    const { result } = renderHook(() => useJobList(signedIn("yours")));
    await waitFor(() => expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a", "b"]));

    let land!: (value: unknown) => void;
    vi.mocked(fetchMatches).mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    let refreshed!: Promise<void>;
    act(() => {
      refreshed = result.current.refresh();
    });
    expect(result.current.list.loading).toBe(true);
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a", "b"]);
    await act(async () => {
      land(page("c", "a", "b"));
      await refreshed;
    });
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["c", "a", "b"]);
    expect(result.current.list.loading).toBe(false);

    vi.mocked(fetchMatches).mockReturnValue(new Promise(() => {}) as never);
    act(() => result.current.reload());
    expect(result.current.list.items).toEqual([]);
  });

  it("moves a job between tabs: out of one, into the other by score, and the counts follow", async () => {
    vi.mocked(fetchMatches).mockImplementation(async (_t, _p, view) => (view === "yours" ? page("a", "b") : page()) as never);
    vi.mocked(fetchOtherJobs).mockResolvedValue({ jobs: [], nextCursor: null });
    const { result, rerender } = renderHook((props) => useJobList(props), { initialProps: signedIn("yours") });
    await waitFor(() => expect(fetchMatches).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.list.loading).toBe(false));
    act(() => {
      result.current.remove("yours", "a");
      result.current.insert("clicked", match("a"), "2026-12-04T01:00:00Z");
      result.current.moveCount("yours", "clicked", match("a"));
    });
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["b"]);
    expect(result.current.counts).toEqual({ yours: 1, more: 5, clicked: 1 });
    rerender(signedIn("clicked"));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["a"]);
    expect(result.current.list.clickedAt).toEqual({ a: "2026-12-04T01:00:00Z" });
    act(() => result.current.insert("yours", match("z", 90)));
    rerender(signedIn("yours"));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["z", "b"]);
  });

  it("asks the server for the filters on, shows the rows already here that pass them meanwhile, and keeps counts for each", async () => {
    const vic = { ...NO_FILTERS, where: ["VIC" as const] };
    vi.mocked(fetchOtherJobs).mockResolvedValue({
      jobs: [job("m", "m", "Melbourne VIC"), job("s", "s", "Sydney NSW +3")],
      nextCursor: null,
    });
    vi.mocked(fetchMatches).mockImplementation(
      async (_t, params) => (params.get("state") === "VIC" ? { ...page(), counts: { yours: 0, more: 1, applied: 0 } } : page()) as never,
    );
    const { result, rerender } = renderHook((props) => useJobList(props), { initialProps: signedIn("more") });
    await waitFor(() => expect(result.current.list.items.map((i) => i.jobId)).toEqual(["m", "s"]));
    await waitFor(() => expect(result.current.counts).toEqual({ yours: 2, more: 5, clicked: 0 }));
    let land!: (value: unknown) => void;
    vi.mocked(fetchOtherJobs).mockReturnValueOnce(new Promise((resolve) => (land = resolve)) as never);
    rerender(signedIn("more", "", "", vic));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["m"]);
    expect(vi.mocked(fetchOtherJobs).mock.calls.at(-1)![1].getAll("state")).toEqual(["VIC"]);
    await act(async () => land({ jobs: [job("m", "m", "Melbourne VIC"), job("r", "r", "Remote (Australia)")], nextCursor: null }));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["m", "r"]);
    await waitFor(() => expect(result.current.counts).toEqual({ yours: 0, more: 1, clicked: 0 }));
    rerender(signedIn("more"));
    expect(result.current.list.items.map((i) => i.jobId)).toEqual(["m", "s"]);
    expect(result.current.counts).toEqual({ yours: 2, more: 5, clicked: 0 });
  });
});
