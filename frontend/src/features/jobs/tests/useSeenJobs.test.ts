import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendSeen } from "../../../api/matches";
import { FLUSH_MS, SEEN_MS, TOP, useSeenJobs } from "../useSeenJobs";

vi.mock("../../../api/matches", () => ({ sendSeen: vi.fn(async () => undefined) }));

// A stand-in IntersectionObserver the test drives: show(id, ratio) reports a card's visible share.
let observers: { callback: IntersectionObserverCallback; watched: Set<Element> }[] = [];
class FakeObserver {
  private readonly me: (typeof observers)[number];
  constructor(callback: IntersectionObserverCallback) {
    this.me = { callback, watched: new Set() };
    observers.push(this.me);
  }
  observe(el: Element) {
    this.me.watched.add(el);
  }
  unobserve(el: Element) {
    this.me.watched.delete(el);
  }
  disconnect() {
    this.me.watched.clear();
  }
}
function show(id: string, ratio: number) {
  for (const { callback, watched } of observers)
    for (const el of watched)
      if ((el as HTMLElement).dataset.id === id)
        act(() =>
          callback(
            [{ target: el, isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          ),
        );
}

const ids = Array.from({ length: 25 }, (_, i) => `job-${i + 1}`);
function cards() {
  for (const id of ids) {
    const card = document.createElement("article");
    card.className = "job";
    card.dataset.id = id;
    document.body.append(card);
  }
}
const sent = () => vi.mocked(sendSeen).mock.calls.map(([, jobIds]) => jobIds);

function setup(props: { token?: string | null; watching?: boolean } = {}) {
  return renderHook((p: { token: string | null; watching: boolean }) => useSeenJobs({ ...p, jobIds: ids }), {
    initialProps: { token: "t", watching: true, ...props },
  });
}

describe("useSeenJobs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    observers = [];
    sessionStorage.clear();
    vi.mocked(sendSeen).mockClear();
    cards();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("counts a top card half on screen for 800ms, and sends the batch every 15 seconds", () => {
    setup();
    show("job-1", 0.6);
    show("job-2", 0.5);
    act(() => vi.advanceTimersByTime(SEEN_MS));
    expect(sent()).toEqual([]); // not before the next batch
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(sent()).toEqual([["job-1", "job-2"]]);
  });

  it("doesn't count a card glimpsed, mostly off screen, or below the top 20", () => {
    setup();
    show("job-1", 0.8);
    act(() => vi.advanceTimersByTime(SEEN_MS - 100));
    show("job-1", 0); // scrolled past
    show("job-2", 0.3);
    show(`job-${TOP + 1}`, 1);
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(sent()).toEqual([]);
    expect([...observers[0]!.watched].map((el) => (el as HTMLElement).dataset.id)).toHaveLength(TOP);
  });

  it("counts each job once a session, even on another visit", () => {
    const first = setup();
    show("job-1", 1);
    act(() => vi.advanceTimersByTime(SEEN_MS + FLUSH_MS));
    first.unmount();
    observers = [];
    setup();
    show("job-1", 1);
    show("job-3", 1);
    act(() => vi.advanceTimersByTime(SEEN_MS + FLUSH_MS));
    expect(sent()).toEqual([["job-1"], ["job-3"]]);
  });

  it("sends at once on leaving Yours and when the page is hidden", () => {
    const hook = setup();
    show("job-1", 1);
    act(() => vi.advanceTimersByTime(SEEN_MS));
    hook.rerender({ token: "t", watching: false });
    expect(sent()).toEqual([["job-1"]]);

    hook.rerender({ token: "t", watching: true });
    show("job-2", 1);
    act(() => vi.advanceTimersByTime(SEEN_MS));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(sent()).toEqual([["job-1"], ["job-2"]]);
  });

  it("watches nothing for a visitor, or outside Yours", () => {
    setup({ token: null });
    setup({ watching: false });
    expect(observers).toEqual([]);
  });

  it("drops a batch that fails to send, without retrying", async () => {
    vi.mocked(sendSeen).mockRejectedValueOnce(new Error("offline"));
    setup();
    show("job-1", 1);
    act(() => vi.advanceTimersByTime(SEEN_MS + FLUSH_MS));
    await act(async () => vi.advanceTimersByTime(FLUSH_MS * 2));
    expect(sent()).toEqual([["job-1"]]);
  });
});
