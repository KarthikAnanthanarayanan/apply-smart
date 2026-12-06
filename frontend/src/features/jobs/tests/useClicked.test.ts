import { act, renderHook, waitFor } from "@testing-library/react";
import { type MouseEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api/client";
import type { Job } from "../../../api/jobs";
import { setApplied, type Match } from "../../../api/matches";
import { openedText, useClicked } from "../useClicked";
import type { Tab } from "../useJobList";

vi.mock("../../../api/matches", () => ({ setApplied: vi.fn(async () => "2026-12-05T01:00:00Z") }));

const NOT_OPEN = "That job is no longer open.";
// The next request fails, after a moment, as a server would answer it.
function failNext() {
  let fail!: () => void;
  vi.mocked(setApplied).mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new ApiError(NOT_OPEN, 404)))));
  return () => act(() => fail());
}

const JOB = { jobId: "j1", title: "Data Analyst", company: "Acme", applyUrl: "https://example.com/apply", listing: false } as Job;
const MATCH = { ...JOB, matchScore: 80, appliedAt: null } as Match;

function setup(token: string | null, tab: Tab) {
  const showToast = vi.fn();
  const lists = { remove: vi.fn(), insert: vi.fn(), moveCount: vi.fn() };
  const hook = renderHook(() => useClicked({ token, tab, lists, showToast, onGone: () => undefined }));
  return { hook, showToast, lists };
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
    const { hook, showToast, lists } = setup("token", "yours");
    const { event, preventDefault } = click();
    act(() => hook.result.current.apply(MATCH, event));
    act(() => hook.result.current.apply(MATCH, event)); // a second click while it moves does nothing more
    expect(preventDefault).not.toHaveBeenCalled();
    await waitFor(() => expect(lists.remove).toHaveBeenCalledWith("yours", "j1"));
    expect(lists.insert).toHaveBeenCalledWith("clicked", MATCH, expect.stringMatching(/^\d{4}-\d\d-\d\dT/));
    expect(lists.moveCount).toHaveBeenCalledWith("yours", "clicked", expect.anything());
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("Opened Acme’s careers page. Saved to Applied.", expect.objectContaining({ label: "Undo" }));
    act(() => showToast.mock.calls[0]![1].run());
    expect(lists.insert).toHaveBeenLastCalledWith("yours", MATCH, undefined);
  });

  it("keeps a visitor's Applied on their device", async () => {
    const { hook, lists } = setup(null, "more");
    act(() => hook.result.current.apply(JOB, click().event));
    await waitFor(() => expect(lists.remove).toHaveBeenCalledWith("more", "j1"));
    expect(localStorage.length).toBe(1);
  });

  it("waits for the user to come back from the job's tab before the card leaves", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { hook, showToast, lists } = setup("token", "yours");
    act(() => hook.result.current.apply(MATCH, click().event));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(lists.remove).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(lists.remove).toHaveBeenCalled());
    visibility.mockRestore();
  });

  it("only opens the page again on Applied, and only opens it for a signed-in user's unscored job", () => {
    const applied = setup("token", "clicked");
    act(() => applied.hook.result.current.apply(MATCH, click().event));
    expect(applied.lists.remove).not.toHaveBeenCalled();
    expect(applied.showToast).toHaveBeenCalledWith("Opened Acme’s careers page again.");
    const more = setup("token", "more");
    act(() => more.hook.result.current.apply(JOB, click().event));
    expect(more.lists.remove).not.toHaveBeenCalled();
    expect(more.showToast).not.toHaveBeenCalled();
  });

  it("says where Apply went without naming a job site", () => {
    expect(openedText({ ...JOB, listing: true })).toBe("Opened the job listing");
    expect(openedText({ ...JOB, company: null })).toBe("Opened the job’s page");
  });
});

describe("useClicked's rollbacks", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(setApplied).mockClear();
  });

  it("moves the job before the server answers, and puts it back with the server's sentence when the save fails", async () => {
    const fail = failNext();
    const { hook, showToast, lists } = setup("token", "yours");
    act(() => hook.result.current.apply(MATCH, click().event));
    await waitFor(() => expect(lists.remove).toHaveBeenCalledWith("yours", "j1")); // shown at once, still unanswered
    expect(showToast).toHaveBeenLastCalledWith("Opened Acme’s careers page. Saved to Applied.", expect.anything());
    fail();
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith(NOT_OPEN));
    expect(lists.remove).toHaveBeenLastCalledWith("clicked", "j1");
    expect(lists.insert).toHaveBeenLastCalledWith("yours", MATCH, undefined);
    expect(lists.moveCount).toHaveBeenLastCalledWith("clicked", "yours", expect.anything());
  });

  it("takes Undo back when its request fails, so the job stays in Applied", async () => {
    const { hook, showToast, lists } = setup("token", "yours");
    act(() => hook.result.current.apply(MATCH, click().event));
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    const fail = failNext();
    act(() => showToast.mock.calls[0]![1].run());
    expect(lists.insert).toHaveBeenLastCalledWith("yours", MATCH, undefined); // back at once
    await waitFor(() => expect(setApplied).toHaveBeenCalledTimes(2));
    fail();
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith(NOT_OPEN));
    expect(lists.insert).toHaveBeenLastCalledWith("clicked", MATCH, expect.any(String));
    expect(lists.moveCount).toHaveBeenLastCalledWith("yours", "clicked", expect.anything());
    expect(vi.mocked(setApplied).mock.calls.map((c) => c[2])).toEqual([true, false]); // in the order they were made
  });

  it("returns a job moved back to Applied, with the day it was applied to, when Move back fails", async () => {
    const fail = failNext();
    const { hook, showToast, lists } = setup("token", "clicked");
    const applied = { ...MATCH, appliedAt: "2026-12-01T00:00:00Z" };
    let moved!: Promise<void>;
    act(() => {
      moved = hook.result.current.moveBack(applied, "2026-12-01T00:00:00Z");
    });
    await waitFor(() => expect(lists.remove).toHaveBeenCalledWith("clicked", "j1"));
    expect(showToast).toHaveBeenLastCalledWith("Moved back to your jobs.");
    fail();
    await act(() => moved);
    expect(showToast).toHaveBeenLastCalledWith(NOT_OPEN);
    expect(lists.insert).toHaveBeenLastCalledWith("clicked", applied, "2026-12-01T00:00:00Z");
    expect(lists.moveCount).toHaveBeenLastCalledWith("yours", "clicked", expect.anything());
  });

  it("leaves the job where it is when a failed request has been overtaken by a newer move", async () => {
    const { hook, showToast, lists } = setup("token", "yours");
    const fail = failNext();
    act(() => hook.result.current.apply(MATCH, click().event));
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    act(() => showToast.mock.calls[0]![1].run()); // Undo before Apply's request has failed
    const inserts = lists.insert.mock.calls.length;
    fail();
    await waitFor(() => expect(setApplied).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lists.insert).toHaveBeenCalledTimes(inserts);
    expect(showToast).toHaveBeenCalledTimes(1); // no error: the job is already back where the user put it
  });
});
