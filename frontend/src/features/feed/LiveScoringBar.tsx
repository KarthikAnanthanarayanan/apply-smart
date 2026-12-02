export interface LiveScoring {
  done: boolean;
  count: number;
}

const au = (n: number) => n.toLocaleString("en-AU");

export function LiveScoringBar({ live }: { live: LiveScoring }) {
  const filled = live.done ? 1 : Math.min(0.9, live.count / (live.count + 20));
  return (
    <div className="lp-live" role="status" aria-live="polite">
      <span className="lp-live-dot" aria-hidden="true" data-done={live.done ? "true" : "false"} />
      <span className="lp-live-title">{live.done ? `All ${au(live.count)} jobs scored` : "Scoring your matches"}</span>
      <span className="lp-live-count">{live.done ? "" : `${au(live.count)} scored`}</span>
      <span className="lp-live-bar" aria-hidden="true">
        <span style={{ transform: `scaleX(${filled.toFixed(3)})` }} />
      </span>
    </div>
  );
}
