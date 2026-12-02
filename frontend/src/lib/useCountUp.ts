import { useEffect, useRef, useState } from "react";
import { stillMotion } from "./motion";

const DURATION_MS = 480;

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
    const startedAt = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / DURATION_MS);
      const eased = 1 - Math.pow(1 - progress, 3);
      setValue(Math.round(target * eased));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, run]);
  return value;
}
