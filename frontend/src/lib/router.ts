import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { stillMotion } from "./motion";

export type View = "jobs" | "how" | "profile" | "privacy";

const VIEWS: readonly string[] = ["jobs", "how", "profile", "privacy"] satisfies View[];

export function viewFromHash(hash: string): View {
  const name = hash.replace(/^#/, "");
  return VIEWS.includes(name) ? (name as View) : "jobs";
}

// Swaps the page with the View Transitions API: the new page dissolves in over the old one and settles (the timings
// are in app.css). Without the API, the new page fades in and rises 8px instead.
function swap(update: () => void) {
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
    const transition = doc.startViewTransition(run);
    // A page swap started while another animates skips the first, whose promises then reject: not an error.
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});
    return;
  }
  run();
  document.getElementById("view")?.animate?.(
    [
      { opacity: 0, transform: "translateY(8px)" },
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
  // The page being shown or on its way: a page swap renders a moment later (a view transition first captures the old
  // page), and a Back or a link in that moment must compare against where it's going, not where it was.
  const current = useRef(view);

  useEffect(() => {
    window.history.replaceState({ view: current.current }, "", `#${current.current}`);
    const onPop = () => {
      const next = viewFromHash(window.location.hash);
      if (next === current.current) return;
      current.current = next;
      swap(() => setView(next));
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
    current.current = next;
    swap(() => {
      before?.();
      setView(next);
    });
  }, []);

  return { view, go };
}
