import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Stats } from "../api/jobs";
import { StarIcon } from "../components/Icons";
import { CINE_TOTAL_MS, cineEnd, userTookOver } from "../lib/cine";
import { number } from "../lib/format";
import { stillMotion } from "../lib/motion";
import { STEP_ICONS } from "./howIcons";

const COUNT_MS = 900;
const TOUR_MS = [1900, 1500, 1900, 1400]; // Read, Understood, Shortlisted, Scored
const TOUR_GAP_MS = 160;
const TOUR_FALLBACK_MS = 5200; // in case the hero's last badge never pops

interface Props {
  stats: Stats | null;
  scored: number | null; // the user's matches, once they have a confirmed profile
}

// A stat that counts up from 0 once its number is known.
function CountUp({ to, delay }: { to: number | null; delay: number }) {
  const [shown, setShown] = useState<number | null>(() => (to === null ? null : stillMotion() ? to : 0));
  useEffect(() => {
    if (to === null) return;
    if (stillMotion()) {
      setShown(to);
      return;
    }
    const start = performance.now() + delay;
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
      setShown(Math.round(to * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, delay]);
  return <b>{shown === null ? "—" : number(shown)}</b>;
}

// The Shortlisted funnel: each ball falls in, bounces off the wall, rolls down and drops out of the spout.
function dropBalls(step: Element, timers: ReturnType<typeof setTimeout>[]) {
  step.querySelectorAll<SVGElement>(".m-ball").forEach((ball) => {
    const go = () =>
      ball.querySelectorAll<SVGAnimationElement>("animateMotion, animate").forEach((animation) => {
        try {
          animation.beginElement();
        } catch {
          return;
        }
      });
    timers.push(setTimeout(go, Number(ball.dataset.delay) || 0));
  });
}

// The steps rise in; once the hero's pipeline has given its last badge (and the cinematic intro has settled), a tour
// lights up each step in turn and plays its icon, once, then the page rests. Nothing moves with reduced motion.
export function HowPage({ stats, scored }: Props) {
  const [play] = useState(() => !stillMotion());
  const [touring, setTouring] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const stepList = useRef<HTMLOListElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!play) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let started = false;
    const visit = (i: number) => {
      setActive(i);
      const step = stepList.current?.children[i];
      if (step && !userTookOver()) step.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (step?.querySelector(".m-ball")) dropBalls(step, timers);
      timers.push(
        setTimeout(() => {
          if (i + 1 < TOUR_MS.length) visit(i + 1);
          else setActive(null);
        }, TOUR_MS[i]! + TOUR_GAP_MS),
      );
    };
    const startTour = () => {
      if (started) return;
      started = true;
      const settle = cineEnd("how", () => (mounted.current ? "how" : "")) ? CINE_TOTAL_MS : 0;
      timers.push(
        setTimeout(() => {
          setTouring(true);
          visit(0);
        }, settle),
      );
    };
    const badges = document.querySelectorAll(".art-how .hw-badge");
    const lastBadge = badges[badges.length - 1];
    const onPop = (event: Event) => {
      if ((event as AnimationEvent).animationName === "pop") startTour();
    };
    lastBadge?.addEventListener("animationend", onPop);
    timers.push(setTimeout(startTour, TOUR_FALLBACK_MS));
    return () => {
      mounted.current = false;
      lastBadge?.removeEventListener("animationend", onPop);
      timers.forEach(clearTimeout);
    };
  }, [play]);

  const employers = stats ? `${number(stats.employers)} ` : ""; // the real count; until it's in, the line reads without it
  const steps = [
    { title: "Read", text: `Every night we check ${employers}career sites from small startups to big companies.` },
    { title: "Understood", text: "Our AI reads each ad like a recruiter would and picks out the role, its level and what it asks for." },
    {
      title: "Shortlisted",
      text: "It then matches every job to your roles and resume so you never waste hours scrolling job sites or applying to the wrong jobs.",
    },
    {
      title: "Scored",
      text: "Our AI is trained on over a thousand real matches and scores each job out of 100. Every job scoring 30 or more goes into Yours and you always get at least 250.",
    },
  ];
  return (
    <section className="narrow" aria-labelledby="how-h">
      <div className={`card how${play ? " play" : ""}${touring ? " go" : ""}`}>
        <div className="how-top">
          <span className="ai-badge">
            <StarIcon />
            AI-powered
          </span>
          <h1 id="how-h" className="title">
            How we shortlist jobs
          </h1>
        </div>
        <p className="lede">
          Every night, our AI reads every new job, and when you open the app it works out how well each one fits <u>you</u>, so your best
          options are waiting <strong>before anyone else has seen them</strong>.
        </p>
        <div className="stats">
          <div className="stat">
            <CountUp to={stats?.jobs ?? null} delay={120} />
            <span>jobs read nightly</span>
          </div>
          <div className="stat">
            <CountUp to={stats?.employers ?? null} delay={210} />
            <span>employer sites</span>
          </div>
          {scored !== null && (
            <div className="stat">
              <CountUp to={scored} delay={300} />
              <span>scored for you</span>
            </div>
          )}
        </div>
        <ol className="steps" ref={stepList}>
          {steps.map((step, i) => (
            <li key={step.title} className={`step${active === i ? " active" : ""}`} style={{ "--i": i } as CSSProperties}>
              <svg className="howmini" viewBox="0 0 56 32" aria-hidden="true" dangerouslySetInnerHTML={{ __html: STEP_ICONS[i]! }} />
              <em>{String(i + 1).padStart(2, "0")}</em>
              <strong>{step.title}</strong>
              <small>{step.text}</small>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
