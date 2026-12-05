import { act, renderHook, waitFor } from "@testing-library/react";
import { type MouseEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { openedText, useClicked } from "./useClicked";
import type { Tab } from "./useJobList";

vi.mock("../../api/matches", () => ({ setApplied: vi.fn(async () => "2026-12-05T01:00:00Z") }));

const JOB = { jobId: "j1", title: "Data Analyst", company: "Acme", applyUrl: "https://example.com/apply", listing: false } as Job;
const MATCH = { ...JOB, matchScore: 80, matchedTitle: null, appliedAt: null } as Match;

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
    expect(lists.insert).toHaveBeenCalledWith("clicked", MATCH, "2026-12-05T01:00:00Z");
    expect(lists.moveCount).toHaveBeenCalledWith("yours", "clicked");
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
