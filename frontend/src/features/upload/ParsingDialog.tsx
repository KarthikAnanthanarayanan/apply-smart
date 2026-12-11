import { useEffect, useState } from "react";
import { StarIcon, TickIcon } from "../../components/Icons";
import { number } from "../../lib/format";

export interface ParsingState {
  kind: "parsing";
  file: string;
  step: number;
}

export const PARSING_STEPS = [
  "Reading your resume",
  "Finding your experience and projects",
  "Pulling out your skills",
  "Working out roles that suit you",
];

export function ParsingDialog({ state, employers }: { state: ParsingState; employers: number | null }) {
  const share = (state.step + 1) / PARSING_STEPS.length;
  // The motivating lines, one at a time rising in above the steps (with reduced motion it simply swaps), round and
  // round until the resume is read. The last names the real count of career sites, so it waits until that's known.
  const lines = [
    "This is LinkedIn on steroids.",
    "Finding the best jobs you’d never have seen.",
    "Pulled from startups, big companies and everyone in between.",
    ...(employers ? [`Reading ${number(employers)} career sites so you don’t have to.`] : []),
  ];
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTurn((n) => n + 1), 3200); // each line stays this long before the next rises in
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <h2 id="m-h">Reading your resume</h2>
      <p className="muted">{state.file}</p>
      <p className="hype" aria-live="polite">
        <span key={turn} className="hype-t">
          <StarIcon />
          {lines[turn % lines.length]}
        </span>
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
      >
        <span style={{ transform: `scaleX(${share.toFixed(3)})` }} />
      </div>
      <ol className="msteps">
        {PARSING_STEPS.map((step, i) => {
          const done = state.step > i;
          const current = state.step === i;
          return (
            <li key={step} className={done ? "done" : current ? "cur" : ""}>
              <span aria-hidden="true">{done && <TickIcon />}</span>
              {step}
              <span className="sr">{done ? ", done" : current ? ", in progress" : ""}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
