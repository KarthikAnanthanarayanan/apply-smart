import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { stillMotion } from "./motion";

export type View = "jobs" | "how" | "profile" | "privacy";

// Page order sets the direction of a page change: further along slides in from the right, back from the left.
const ORDER: Record<View, number> = { jobs: 0, how: 1, profile: 2, privacy: 3 };

export function viewFromHash(hash: string): View {
  const name = hash.replace(/^#/, "");
  return name in ORDER ? (name as View) : "jobs";
}

export function direction(from: View, to: View): "forward" | "back" {
  return ORDER[to] >= ORDER[from] ? "forward" : "back";
}

// Swaps the page with the View Transitions API: the old page leaves in 130ms, then the new one enters in 260ms after
// a 110ms delay (the timings are in app.css). Without the API, the new page fades in from the side instead.
function swap(dir: "forward" | "back", update: () => void) {
  const run = () => {
    flushSync(update);
    window.scrollTo(0, 0);
  };
  if (stillMotion()) {
    run();
    return;
  }
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void>; ready: Promise<void> };
  };
  if (doc.startViewTransition) {
    document.documentElement.dataset.dir = dir;
    const transition = doc.startViewTransition(run);
    // A page swap started while another animates skips the first, whose promises then reject: not an error.
    transition.ready.catch(() => {});
    void transition.finished.catch(() => {}).finally(() => delete document.documentElement.dataset.dir);
    return;
  }
  run();
  const view = document.getElementById("view");
  const x = dir === "back" ? -28 : 28;
  view?.animate?.(
    [
      { opacity: 0, transform: `translateX(${x}px)` },
      { opacity: 1, transform: "none" },
    ],
    {
      duration: 260,
      delay: 60,
      fill: "backwards",
      easing: "cubic-bezier(.2,.8,.2,1)",
    },
  );
}

export function useRoute() {
  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  const current = useRef(view);
  current.current = view;

  useEffect(() => {
    window.history.replaceState({ view: current.current }, "", `#${current.current}`);
    const onPop = () => {
      const next = viewFromHash(window.location.hash);
      if (next === current.current) return;
      swap(direction(current.current, next), () => setView(next));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Goes to a page; before runs inside the same update, so the new page renders with its state already set.
  const go = useCallback((next: View, before?: () => void) => {
    if (window.location.hash !== `#${next}`) window.history.pushState({ view: next }, "", `#${next}`);
    if (next === current.current && !before) {
      window.scrollTo({ top: 0, behavior: stillMotion() ? "auto" : "smooth" });
      return;
    }
    swap(direction(current.current, next), () => {
      before?.();
      setView(next);
    });
  }, []);

  return { view, go };
}
