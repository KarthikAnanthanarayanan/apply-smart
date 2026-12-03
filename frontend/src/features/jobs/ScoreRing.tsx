import { ringStyle } from "../../lib/jobText";

const CIRCUMFERENCE = 188.5;

export function ScoreRing({ score, shown }: { score: number; shown: number | null }) {
  const { colour, opacity, tile } = ringStyle(score);
  const offset = (CIRCUMFERENCE * (1 - score / 100)).toFixed(1);
  return (
    <div className="tile" style={{ background: tile }}>
      <span className="ring">
        <svg width="58" height="58" viewBox="0 0 72 72" role="img" aria-label={`Match score ${score} out of 100`}>
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
          <circle
            className="arc"
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: colour, strokeOpacity: opacity }}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="num" aria-hidden="true">
          {shown ?? score}
        </span>
      </span>
    </div>
  );
}
