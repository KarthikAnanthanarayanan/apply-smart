import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { Stats } from "../api/jobs";
import { StarIcon } from "../components/Icons";
import { cine, cineEnd } from "../lib/cine";
import { number } from "../lib/format";
import { stillMotion } from "../lib/motion";

const TOUR_MS = [1900, 1500, 1900, 1400]; // Read, Understood, Shortlisted, Scored

// The four step icons on Why you’re ahead: a magnifier over an ad,
// a ticked checklist, a funnel the shortlisted balls bounce through (SMIL, started by the tour), and a score ring.
const STEP_ICONS = [
  `<rect class="m-ad" x="4" y="3" width="28" height="26" rx="4"/><rect class="m-adline" x="9" y="9" width="18" height="2.6" rx="1.3"/><rect class="m-adline" x="9" y="14.5" width="13" height="2.6" rx="1.3"/><rect class="m-adline" x="9" y="20" width="16" height="2.6" rx="1.3"/><g class="m-glass"><circle cx="38" cy="15" r="7.5"/><path d="M43.5 20.5l6 6"/></g>`,
  `<g class="m-item" style="--d:0"><circle cx="10" cy="6" r="4.2"/><path d="M8 6.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="4.7" width="28" height="2.8" rx="1.4"/><g class="m-item" style="--d:1"><circle cx="10" cy="16" r="4.2"/><path d="M8 16.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="14.7" width="22" height="2.8" rx="1.4"/><g class="m-item" style="--d:2"><circle cx="10" cy="26" r="4.2"/><path d="M8 26.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="24.7" width="25" height="2.8" rx="1.4"/>`,
  `<path class="m-fbody" d="M9 7H47L32 19V27H24V19Z"/><path class="m-frim" d="M9 7H47"/><g class="m-rest"><circle cx="15" cy="1.5" r="2.4"/><circle cx="21" cy="1.5" r="2.4"/><circle cx="35" cy="1.5" r="2.4"/><circle cx="41" cy="1.5" r="2.4"/></g><circle class="m-ball" r="2.4" cx="0" cy="0" opacity="0" data-delay="0"><animateMotion begin="indefinite" dur="1s" fill="freeze" path="M15 -6 L15 8.7 L17.5 6.6 L21 11.4 L25.2 15.2 L28 20.5 L28 35" calcMode="spline" keyPoints="0.0000;0.2936;0.3588;0.4775;0.5906;0.7104;1.0000" keyTimes="0.00;0.30;0.40;0.55;0.70;0.82;1.00" keySplines=".5 0 1 1;0 0 .4 1;.4 0 .6 1;.4 0 .6 1;.4 0 .6 1;.5 0 1 1"/><animate attributeName="opacity" begin="indefinite" dur="1s" fill="freeze" values="0;1;1;0" keyTimes="0;0.08;0.86;1"/></circle><circle class="m-ball" r="2.4" cx="0" cy="0" opacity="0" data-delay="270"><animateMotion begin="indefinite" dur="1s" fill="freeze" path="M41 -6 L41 8.7 L38.5 6.6 L35 11.4 L30.8 15.2 L28 20.5 L28 35" calcMode="spline" keyPoints="0.0000;0.2936;0.3588;0.4775;0.5906;0.7104;1.0000" keyTimes="0.00;0.30;0.40;0.55;0.70;0.82;1.00" keySplines=".5 0 1 1;0 0 .4 1;.4 0 .6 1;.4 0 .6 1;.4 0 .6 1;.5 0 1 1"/><animate attributeName="opacity" begin="indefinite" dur="1s" fill="freeze" values="0;1;1;0" keyTimes="0;0.08;0.86;1"/></circle><circle class="m-ball" r="2.4" cx="0" cy="0" opacity="0" data-delay="540"><animateMotion begin="indefinite" dur="1s" fill="freeze" path="M21 -6 L21 13.4 L22.6 12.1 L25.6 16.4 L28 20.5 L28 35" calcMode="spline" keyPoints="0.0000;0.4221;0.4670;0.5811;0.6845;1.0000" keyTimes="0.00;0.34;0.44;0.62;0.78;1.00" keySplines=".5 0 1 1;0 0 .4 1;.4 0 .6 1;.4 0 .6 1;.5 0 1 1"/><animate attributeName="opacity" begin="indefinite" dur="1s" fill="freeze" values="0;1;1;0" keyTimes="0;0.08;0.86;1"/></circle><circle class="m-ball" r="2.4" cx="0" cy="0" opacity="0" data-delay="810"><animateMotion begin="indefinite" dur="1s" fill="freeze" path="M35 -6 L35 13.4 L33.4 12.1 L30.4 16.4 L28 20.5 L28 35" calcMode="spline" keyPoints="0.0000;0.4221;0.4670;0.5811;0.6845;1.0000" keyTimes="0.00;0.34;0.44;0.62;0.78;1.00" keySplines=".5 0 1 1;0 0 .4 1;.4 0 .6 1;.4 0 .6 1;.5 0 1 1"/><animate attributeName="opacity" begin="indefinite" dur="1s" fill="freeze" values="0;1;1;0" keyTimes="0;0.08;0.86;1"/></circle><path class="m-fwall" d="M9 7L24 19V27M47 7L32 19V27"/>`,
  `<circle cx="28" cy="16" r="12" fill="none" class="m-track"/><circle class="m-ring" cx="28" cy="16" r="12" fill="none" transform="rotate(-90 28 16)"/><text class="m-num" x="28" y="19.5" text-anchor="middle">94</text>`,
];

function countUp(now: number, start: number, to: number, setShown: (n: number) => void, raf: { id: number }) {
  const k = Math.min(1, Math.max(0, (now - start) / 900));
  setShown(Math.round(to * (1 - Math.pow(1 - k, 3))));
  if (k < 1) raf.id = requestAnimationFrame((t) => countUp(t, start, to, setShown, raf));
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
    const raf = { id: 0 };
    raf.id = requestAnimationFrame((now) => countUp(now, start, to, setShown, raf));
    return () => cancelAnimationFrame(raf.id);
  }, [to, delay]);
  return <b>{shown === null ? "—" : number(shown)}</b>;
}

function visitStep(
  i: number,
  stepList: RefObject<HTMLOListElement | null>,
  timers: ReturnType<typeof setTimeout>[],
  setActive: (i: number | null) => void,
) {
  setActive(i);
  const step = stepList.current?.children[i];
  if (step && !cine.user) step.scrollIntoView({ behavior: "smooth", block: "nearest" });
  // The Shortlisted funnel: each ball falls in, bounces off the wall, rolls down and drops out of the spout.
  step?.querySelectorAll<SVGElement>(".m-ball").forEach((ball) => {
    timers.push(
      setTimeout(
        () =>
          ball.querySelectorAll<SVGAnimationElement>("animateMotion, animate").forEach((animation) => {
            try {
              animation.beginElement();
            } catch {}
          }),
        Number(ball.dataset.delay) || 0,
      ),
    );
  });
  timers.push(
    setTimeout(() => {
      if (i + 1 < TOUR_MS.length) visitStep(i + 1, stepList, timers, setActive);
      else setActive(null);
    }, TOUR_MS[i]! + 160),
  );
}

// The steps rise in; once the hero's pipeline has given its last badge (and the cinematic intro has settled), a tour
// lights up each step in turn and plays its icon, once, then the page rests. Nothing moves with reduced motion.
export function HowPage({
  stats,
  scored,
}: {
  stats: Stats | null;
  scored: number | null; // the user's matches, once they have a confirmed profile
}) {
  const [play] = useState(() => !stillMotion());
  const [touring, setTouring] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const stepList = useRef<HTMLOListElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!play) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const badges = document.querySelectorAll(".art-how .hw-badge");
    const lastBadge = badges[badges.length - 1];
    const listening = new AbortController();
    void new Promise<void>((popped) => {
      lastBadge?.addEventListener("animationend", (event) => (event as AnimationEvent).animationName === "pop" && popped(), {
        signal: listening.signal,
      });
      timers.push(setTimeout(popped, 5200)); // in case the hero's last badge never pops
    }).then(() => {
      const settle = cineEnd("how", () => (mounted.current ? "how" : "")) ? 260 + 420 : 0; // cineEnd's scroll starting, to settled
      timers.push(
        setTimeout(() => {
          setTouring(true);
          visitStep(0, stepList, timers, setActive);
        }, settle),
      );
    });
    return () => {
      mounted.current = false;
      listening.abort();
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
