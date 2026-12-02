import { useEffect, useRef, useState, type RefObject } from "react";
import { stillMotion } from "./format";

type Show = () => void;

let observer: IntersectionObserver | null = null;
const waiting = new Map<Element, Show>();

function watch(el: Element, show: Show): () => void {
  if (typeof IntersectionObserver === "undefined" || stillMotion()) {
    show();
    return () => {};
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      let i = 0;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const reveal = waiting.get(entry.target);
        observer!.unobserve(entry.target);
        waiting.delete(entry.target);
        if (reveal) setTimeout(reveal, Math.min(i++, 4) * 60);
      }
    },
    { threshold: 0.08, rootMargin: "0px 0px -6% 0px" },
  );
  waiting.set(el, show);
  observer.observe(el);
  return () => {
    waiting.delete(el);
    observer?.unobserve(el);
  };
}

export function useReveal(ref: RefObject<Element | null>): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return watch(el, () => setShown(true));
  }, [ref]);
  return shown;
}

export function useCountUp(target: number, run: boolean): number {
  const [value, setValue] = useState(() => (stillMotion() ? target : 0));
  const started = useRef(false);
  useEffect(() => {
    if (!run) return;
    if (stillMotion() || started.current) {
      setValue(target);
      return;
    }
    started.current = true;
    const t0 = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 480);
      setValue(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, run]);
  return value;
}
