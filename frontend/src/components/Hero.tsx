import { useEffect, useRef } from "react";
import { cine, cineEnd, cineStart } from "../lib/cine";
import { stillMotion } from "../lib/motion";
import type { View } from "../lib/router";
import { HERO_ART } from "./heroArt";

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
    const k = Math.min(1, (now - start) / 1500);
    const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    at(from + (target - from) * eased);
    if (k < 1) raf.current = requestAnimationFrame(step);
  };
  at(from);
  raf.current = requestAnimationFrame(step);
}

// Each page's art plays its intro on every visit, once the tab is visible; the first visit in a session also gets the
// cinematic intro (lib/cine). Why you’re ahead ends its intro itself, once its pipeline's last badge pops. Privacy has no
// art; with reduced motion the art shows its final state.
export function Hero({
  view,
  climb,
}: {
  view: View;
  climb: number; // where the climber walks to on the profile pages
}) {
  const hero = useRef<HTMLElement>(null);
  const raf = useRef(0);
  const climbNow = useRef(climb);
  climbNow.current = climb;
  const viewNow = useRef(view);
  viewNow.current = view;

  useEffect(() => {
    const el = hero.current;
    if (!el || view === "privacy") return;
    const current = () => viewNow.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended: ReturnType<typeof setTimeout> | undefined;
    let stopListening = () => {};
    const playJobs = () => {
      if (!cineStart("jobs")) return;
      const badge = el.querySelector(".art-main .hbadge");
      const end = () => {
        clearTimeout(ended);
        stopListening();
        cineEnd("jobs", current);
      };
      const onPop = (event: Event) => {
        if ((event as AnimationEvent).animationName === "pop") end();
      };
      badge?.addEventListener("animationend", onPop);
      stopListening = () => badge?.removeEventListener("animationend", onPop);
      ended = setTimeout(end, 3200); // in case the badge's pop never ends
    };
    const play = () => {
      if (view === "profile") {
        placeClimber(el, climbNow.current, true, raf);
        if (cineStart("profile")) ended = setTimeout(() => cineEnd("profile", current), 1700); // the climber's walk and the rocket's launch
        return;
      }
      if (stillMotion()) return;
      el.classList.remove("play");
      void el.offsetWidth;
      el.classList.add("play");
      if (view === "how") cineStart("how");
      else playJobs();
    };
    const start = () => {
      timer = setTimeout(play, 120);
    };
    if (view === "profile") placeClimber(el, climbNow.current, false, raf);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVisible);
      start();
    };
    if (document.visibilityState === "visible") start();
    else document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      clearTimeout(ended);
      stopListening();
      // The page changed while its intro played: the art goes back to its size, and the intro can play on the next visit.
      if (cine.active === view) {
        cine.active = null;
        el.classList.remove("cine");
      }
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view]);

  // The profile was confirmed while the page was open: the climber steps to the new point.
  useEffect(() => {
    if (view === "profile" && hero.current) placeClimber(hero.current, climb, false, raf);
  }, [climb, view]);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const art = view === "privacy" ? "doc" : view === "how" ? "how" : view === "profile" ? "profile" : "main";
  return <section ref={hero} id="hero" className="hero" data-view={art} dangerouslySetInnerHTML={{ __html: HERO_ART }} />;
}
