import { useEffect, useState, type RefObject } from "react";
import { stillMotion } from "./motion";

type Show = () => void;

let observer: IntersectionObserver | null = null;
const waiting = new Map<Element, Show>();

function revealOnEntry(entries: IntersectionObserverEntry[]) {
  let order = 0;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const reveal = waiting.get(entry.target);
    observer!.unobserve(entry.target);
    waiting.delete(entry.target);
    if (reveal) setTimeout(reveal, Math.min(order++, 4) * 60);
  }
}

function watch(el: Element, show: Show): () => void {
  if (typeof IntersectionObserver === "undefined" || stillMotion()) {
    show();
    return () => {};
  }
  observer ??= new IntersectionObserver(revealOnEntry, { threshold: 0.08, rootMargin: "0px 0px -6% 0px" });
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
