import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type MouseEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { useClicked } from "./useClicked";
import type { ListState, Tab } from "./useJobList";

vi.mock("../../api/matches", () => ({ setApplied: vi.fn(async () => undefined) }));

const JOB = { jobId: "j1", title: "Data Analyst", company: "Acme", applyUrl: "https://example.com/apply", listing: false } as Job;
const MATCH = { ...JOB, matchScore: 80, blockers: [], scoredAt: "", appliedAt: null } as Match;

function setup(token: string | null, tab: Tab, job: Job | Match) {
  const showToast = vi.fn();
  const hook = renderHook(() => {
    const [list, setList] = useState<ListState>({
      key: tab,
      items: [job],
      clickedAt: {},
      nextCursor: null,
      counts: null,
      loading: false,
      error: "",
      retryAt: null,
    });
    return { list, ...useClicked({ token, tab, list, setList, showToast, onGone: () => undefined }) };
  });
  return { hook, showToast };
}

// A click on Apply, as React gives it: currentTarget is the link, inside no card here.
function click() {
  const preventDefault = vi.fn();
  const event = { button: 0, preventDefault, currentTarget: document.createElement("a") };
  return { event: event as unknown as MouseEvent<HTMLAnchorElement>, preventDefault };
}

describe("useClicked's Apply", () => {
  beforeEach(() => localStorage.clear());

  it("lets the link open the job's page, moves the job to Applied and offers Undo", async () => {
    const { hook, showToast } = setup("token", "yours", MATCH);
    const { event, preventDefault } = click();
    act(() => hook.result.current.apply(MATCH, event));
    act(() => hook.result.current.apply(MATCH, event)); // a second click while it moves does nothing more
    expect(preventDefault).not.toHaveBeenCalled();
    await waitFor(() => expect(hook.result.current.list.items).toEqual([]));
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("Moved to Applied.", expect.objectContaining({ label: "Undo" }));
  });

  it("keeps a visitor's Applied on their device", async () => {
    const { hook } = setup(null, "more", JOB);
    act(() => hook.result.current.apply(JOB, click().event));
    await waitFor(() => expect(hook.result.current.list.items).toEqual([]));
    expect(localStorage.length).toBe(1);
  });

  it("waits for the user to come back from the job's tab before the card leaves", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { hook, showToast } = setup("token", "yours", MATCH);
    act(() => hook.result.current.apply(MATCH, click().event));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(hook.result.current.list.items).toHaveLength(1);
    expect(showToast).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(hook.result.current.list.items).toEqual([]));
    expect(showToast).toHaveBeenCalledWith("Moved to Applied.", expect.anything());
    visibility.mockRestore();
  });

  it("only opens the page on Applied and for a signed-in user's ungraded job", () => {
    for (const [token, tab, job] of [
      ["token", "clicked", MATCH],
      ["token", "more", JOB],
    ] as const) {
      const { hook, showToast } = setup(token, tab, job);
      act(() => hook.result.current.apply(job, click().event));
      expect(hook.result.current.list.items).toHaveLength(1);
      expect(showToast).not.toHaveBeenCalled();
    }
  });
});
