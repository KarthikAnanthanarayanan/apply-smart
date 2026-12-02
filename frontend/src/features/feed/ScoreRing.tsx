import { useCountUp } from "../../lib/useCountUp";
import { ringOffset } from "./ringOffset";

export function ScoreRing({ score, counting }: { score: number; counting: boolean }) {
  const offset = ringOffset(score);
  const colour = score >= 75 ? "var(--navy)" : "var(--slate)";
  const shownScore = useCountUp(score, counting);
  return (
    <div className="lp-scoretile" style={{ background: "transparent" }}>
      <span style={{ position: "relative", width: 58, height: 58, display: "block" }}>
        <svg width="58" height="58" viewBox="0 0 72 72" role="img" aria-label={`Match score ${score} out of 100`}>
          <circle cx="36" cy="36" r="30" fill="none" strokeWidth="8" style={{ stroke: "var(--line)" }} />
          <circle
            cx="36"
            cy="36"
            r="30"
            fill="none"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray="188.5 188.5"
            strokeDashoffset={offset}
            className="lp-ring"
            style={{ stroke: colour, strokeOpacity: score < 50 ? 0.4 : 1, ["--off" as string]: offset }}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span aria-hidden="true" className="lp-num" data-n={score}>
          {shownScore}
        </span>
      </span>
    </div>
  );
}
