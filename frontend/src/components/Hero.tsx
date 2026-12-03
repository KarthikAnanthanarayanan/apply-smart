import { useEffect, useRef } from "react";
import type { View } from "../lib/router";
import { stillMotion } from "../lib/motion";
import { HERO_ART } from "./heroArt";

const CLIMB_MS = 1800;

// How far up the trail the climber stands: further once there's a profile, further again once it's confirmed.
export function climbTarget(ready: boolean, hasProfile: boolean): number {
  if (ready) return 0.78;
  return hasProfile ? 0.6 : 0.42;
}

function placeClimber(root: HTMLElement, target: number, animate: boolean, raf: { current: number }) {
  const path = root.querySelector<SVGPathElement>("#ptrail");
  const climber = root.querySelector<SVGGElement>("#pclimber");
  if (!path || !climber || typeof path.getTotalLength !== "function") return;
  const length = path.getTotalLength();
  const at = (k: number) => {
    const p = path.getPointAtLength(length * k);
    const q = path.getPointAtLength(Math.min(length, length * k + 3));
    const facing = q.x >= p.x ? 1 : -1;
    climber.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${1.7 * facing} 1.7)`);
  };
  cancelAnimationFrame(raf.current);
  if (!animate || stillMotion()) {
    at(target);
    return;
  }
  const start = performance.now();
  const from = 0.04;
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / CLIMB_MS);
    const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    at(from + (target - from) * eased);
    if (k < 1) raf.current = requestAnimationFrame(step);
  };
  at(from);
  raf.current = requestAnimationFrame(step);
}

interface Props {
  view: View;
  climb: number; // where the climber walks to on the profile pages
}

// Each page's art plays its intro on every visit, once the tab is visible. Privacy has no hero; with reduced motion
// the art shows its final state.
export function Hero({ view, climb }: Props) {
  const hero = useRef<HTMLElement>(null);
  const raf = useRef(0);
  const climbNow = useRef(climb);
  climbNow.current = climb;

  useEffect(() => {
    const el = hero.current;
    if (!el || view === "privacy") return;
    const play = () => {
      if (view === "profile") {
        placeClimber(el, climbNow.current, true, raf);
        return;
      }
      if (stillMotion()) return;
      el.classList.remove("play");
      void el.offsetWidth;
      el.classList.add("play");
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      timer = setTimeout(play, 120);
    };
    if (view === "profile") placeClimber(el, climbNow.current, false, raf);
    if (document.visibilityState === "visible") {
      start();
      return () => clearTimeout(timer);
    }
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVisible);
      start();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view]);

  // The profile was confirmed or deleted while the page was open: the climber steps to the new point.
  useEffect(() => {
    if (view === "profile" && hero.current) placeClimber(hero.current, climb, false, raf);
  }, [climb, view]);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const art = view === "privacy" ? "doc" : view === "how" ? "how" : view === "profile" ? "profile" : "main";
  return <section ref={hero} className="hero" data-view={art} dangerouslySetInnerHTML={{ __html: HERO_ART }} />;
}
