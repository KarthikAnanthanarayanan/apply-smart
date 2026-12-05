import { useRef, type CSSProperties } from "react";
import { ringStyle } from "../../lib/jobText";
import { useRingSweep } from "./useCardMotion";

const CIRCUMFERENCE = 188.5;

// A scored job's ring: 52px, brand from 75, slate below, faded under 50. matchedTitle, the role it was matched to, is
// in its label and tooltip.
export function ScoreRing({ jobId, score, matchedTitle }: { jobId: string; score: number; matchedTitle: string | null }) {
  const ring = useRef<HTMLSpanElement>(null);
  const { sweep, instant, shown } = useRingSweep(ring, jobId, score);
  const { colour, opacity } = ringStyle(score);
  const offset = (CIRCUMFERENCE * (1 - score / 100)).toFixed(1);
  const label = `Match score ${score} out of 100${matchedTitle ? ` for ${matchedTitle}` : ""}`;
  return (
    <div className="tile" title={matchedTitle ? `Matched to ${matchedTitle}` : undefined}>
      <span ref={ring} className={`ring${sweep ? " sweep" : ""}${instant ? " instant" : ""}`}>
        <svg viewBox="0 0 72 72" role="img" aria-label={label}>
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
          <circle
            className="arc"
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: colour, strokeOpacity: opacity, "--off": offset } as CSSProperties}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="num" aria-hidden="true">
          {shown}
        </span>
      </span>
    </div>
  );
}
