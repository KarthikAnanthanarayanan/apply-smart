import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { stillMotion } from "../../lib/motion";

const STAGGER_MS = 45;
const MAX_STAGGERED = 7;
const COUNT_MS = 900;
const COUNT_AFTER_MS = 120; // the arc starts sweeping first
const BEAT_AFTER_MS = 500;
const BEAT_STEP_MS = 180;
const MAX_BEAT_STEPS = 5;
const WAVE_GAP_MS = 400;

// Cards already shown once, so showing them again (a tab switched back, a list redrawn) doesn't replay their entrance.
// Cleared when the scores change.
const seen = new Set<string>();

export function forgetShownCards(): void {
  seen.clear();
}

type OnEntry = (entry: IntersectionObserverEntry, order: number) => void;

// One IntersectionObserver per kind of watch, shared by every card.
function watcher(options: IntersectionObserverInit) {
  const watched = new Map<Element, OnEntry>();
  let observer: IntersectionObserver | null = null;
  return (el: Element, onEntry: OnEntry): (() => void) => {
    if (typeof IntersectionObserver === "undefined") {
      let on = true;
      queueMicrotask(() => on && onEntry({ isIntersecting: true, target: el } as unknown as IntersectionObserverEntry, 0));
      return () => {
        on = false;
      };
    }
    observer ??= new IntersectionObserver((entries) => {
      let order = 0;
      for (const entry of entries) watched.get(entry.target)?.(entry, entry.isIntersecting ? order++ : 0);
    }, options);
    watched.set(el, onEntry);
    observer.observe(el);
    return () => {
      observer?.unobserve(el);
      watched.delete(el);
    };
  };
}

const watchRows = watcher({ threshold: 0.08, rootMargin: "0px 0px -6% 0px" });
const watchRings = watcher({ threshold: 0.6 });
const watchTeasers = watcher({ threshold: 0.9 });

type Phase = "waiting" | "in" | "instant";

// A row rises in the first time it scrolls into view, a few at a time (45ms apart, up to 7).
export function useCardMotion(ref: RefObject<HTMLElement | null>, key: string) {
  const [phase, setPhase] = useState<Phase>(() => (stillMotion() || seen.has(key) ? "instant" : "waiting"));

  useLayoutEffect(() => {
    if (phase !== "waiting" || !ref.current) return;
    seen.add(key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watchRows(ref.current, (entry, order) => {
      if (!entry.isIntersecting) return;
      stop();
      timer = setTimeout(() => setPhase("in"), Math.min(order, MAX_STAGGERED) * STAGGER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
    // Runs once per card: the motion is for its first appearance.
  }, []);

  return phase;
}

// Each time a score ring scrolls into view, its arc sweeps round from empty to the score and the number counts up with
// it (quartic, 900ms, after 120ms). With reduced motion the ring shows its score at once.
export function useRingSweep(ref: RefObject<HTMLElement | null>, score: number) {
  const still = stillMotion();
  const [state, setState] = useState<{ sweep: boolean; shown: number }>({ sweep: still, shown: still ? score : 0 });
  const raf = useRef(0);

  useEffect(() => {
    if (still || !ref.current) return;
    const el = ref.current;
    const stop = watchRings(el, (entry) => {
      cancelAnimationFrame(raf.current);
      if (!entry.isIntersecting) {
        setState({ sweep: false, shown: 0 });
        return;
      }
      setState({ sweep: true, shown: 0 });
      const start = performance.now();
      const step = (now: number) => {
        const k = Math.min(1, Math.max(0, (now - start - COUNT_AFTER_MS) / COUNT_MS));
        setState({ sweep: true, shown: Math.round(score * (1 - Math.pow(1 - k, 4))) });
        if (k < 1) raf.current = requestAnimationFrame(step);
      };
      raf.current = requestAnimationFrame(step);
    });
    return () => {
      stop();
      cancelAnimationFrame(raf.current);
    };
  }, [still, score, ref]);

  return { sweep: state.sweep, instant: still, shown: still ? score : state.shown };
}

let wave = 0;
let waveTimer: ReturnType<typeof setTimeout> | undefined;

// "See score": the pill pulses twice as its row arrives on screen, and again whenever it scrolls back into view; rows
// arriving together pulse a beat apart. Nothing loops on its own, and nothing moves with reduced motion.
export function useTeaserBeat(ref: RefObject<HTMLElement | null>) {
  const [beat, setBeat] = useState(0); // 0: resting; each new number restarts the pulse

  useEffect(() => {
    if (stillMotion() || !ref.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watchTeasers(ref.current, (entry) => {
      clearTimeout(timer);
      if (!entry.isIntersecting) {
        setBeat(0);
        return;
      }
      const delay = BEAT_AFTER_MS + Math.min(wave++, MAX_BEAT_STEPS) * BEAT_STEP_MS;
      clearTimeout(waveTimer);
      waveTimer = setTimeout(() => (wave = 0), WAVE_GAP_MS);
      timer = setTimeout(() => setBeat((n) => n + 1), delay);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [ref]);

  return beat;
}
