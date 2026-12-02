import { useCallback, useEffect, useState, type RefObject } from "react";
import { stillMotion } from "../lib/motion";

const CLIMBER_START = 0.22;
const CLIMBER_WITH_PROFILE = 0.5;
const CLIMB_ON_SCROLL = 0.22;
const CLIMBER_TOP = 0.94;

function placeClimber(scrollY: number, heroHeight: number, hasProfile: boolean) {
  const path = document.getElementById("lp-trail-path") as unknown as SVGPathElement | null;
  const climber = document.getElementById("lp-climber");
  if (!path || !climber || !path.getTotalLength) return;
  const base = hasProfile ? CLIMBER_WITH_PROFILE : CLIMBER_START;
  const scrolled = Math.min(1, (scrollY || 0) / Math.max(1, heroHeight || 400));
  const extra = stillMotion() ? 0 : scrolled * CLIMB_ON_SCROLL;
  const length = path.getTotalLength();
  const at = Math.min(CLIMBER_TOP, base + extra) * length;
  const here = path.getPointAtLength(at);
  const ahead = path.getPointAtLength(Math.min(length, at + 4));
  const facing = ahead.x >= here.x ? 1 : -1;
  climber.setAttribute("transform", `translate(${here.x.toFixed(1)} ${here.y.toFixed(1)}) scale(${1.7 * facing} 1.7)`);
}

function moveScenery(scrollY: number, heroHeight: number) {
  const progress = Math.min(1, scrollY / Math.max(1, heroHeight));
  const rocket = document.getElementById("lp-rocket");
  if (rocket) rocket.style.transform = `translate(${(progress * 22).toFixed(1)}px, ${(-progress * 70).toFixed(1)}px)`;
  document.querySelectorAll<SVGElement>(".lp-px").forEach((el) => {
    const factor = parseFloat(el.getAttribute("data-f") || "0");
    el.style.transform = `translateY(${(scrollY * factor).toFixed(1)}px)`;
  });
}

export function useHeroScroll(heroRef: RefObject<HTMLElement | null>, hasProfile: boolean) {
  const [docked, setDocked] = useState(false);
  const [showTop, setShowTop] = useState(false);

  const update = useCallback(() => {
    const scrollY = window.scrollY || 0;
    const heroHeight = heroRef.current ? heroRef.current.offsetHeight : 400;
    setDocked(scrollY > Math.max(120, heroHeight - 40));
    setShowTop(scrollY > (window.innerHeight || 800) * 2);
    placeClimber(scrollY, heroHeight, hasProfile);
    if (!stillMotion()) moveScenery(scrollY, heroHeight);
  }, [heroRef, hasProfile]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    update();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [update]);

  return { docked, showTop };
}
