import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { stillMotion } from "../../lib/motion";

const COUNT_MS = 900;
const COUNT_AFTER_MS = 120; // the arc starts drawing first
const STAGGER_MS = 45;
const MAX_STAGGERED = 7;

// Cards already shown once, so a re-render doesn't play them again. Cleared when the scores change.
const seen = new Set<string>();

export function forgetShownCards(): void {
  seen.clear();
}

type Watch = (entry: IntersectionObserverEntry, order: number) => void;
const watched = new Map<Element, Watch>();
let observer: IntersectionObserver | null = null;

function watch(el: Element, onSeen: Watch): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onSeen({ isIntersecting: true } as IntersectionObserverEntry, 0);
    return () => undefined;
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      let order = 0;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer?.unobserve(entry.target);
        watched.get(entry.target)?.(entry, Math.min(order++, MAX_STAGGERED));
        watched.delete(entry.target);
      }
    },
    { threshold: 0.08, rootMargin: "0px 0px -6% 0px" },
  );
  watched.set(el, onSeen);
  observer.observe(el);
  return () => {
    observer?.unobserve(el);
    watched.delete(el);
  };
}

type Phase = "waiting" | "in" | "instant";

// A row rises in the first time it scrolls into view, a few at a time, and its score counts up.
export function useCardMotion(ref: RefObject<HTMLElement | null>, key: string, score: number | null) {
  const [phase, setPhase] = useState<Phase>(() => (stillMotion() || seen.has(key) ? "instant" : "waiting"));
  const [shownScore, setShownScore] = useState<number | null>(phase === "waiting" && score !== null ? 0 : score);
  const raf = useRef(0);

  useLayoutEffect(() => {
    if (phase !== "waiting" || !ref.current) return;
    seen.add(key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watch(ref.current, (_entry, order) => {
      timer = setTimeout(() => {
        setPhase("in");
        if (score === null) return;
        const start = performance.now();
        const step = (now: number) => {
          const k = Math.min(1, Math.max(0, (now - start - COUNT_AFTER_MS) / COUNT_MS));
          setShownScore(Math.round(score * (1 - Math.pow(1 - k, 4))));
          if (k < 1) raf.current = requestAnimationFrame(step);
        };
        raf.current = requestAnimationFrame(step);
      }, order * STAGGER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
    // Runs once per card: the motion is for its first appearance.
  }, []);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return { phase, shownScore: phase === "instant" ? score : shownScore };
}
