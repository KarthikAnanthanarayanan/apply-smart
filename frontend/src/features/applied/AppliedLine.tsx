import { dayMonth } from "../../lib/format";

export function AppliedLine({ appliedAt, title, onMoveBack }: { appliedAt: string; title: string; onMoveBack: () => void }) {
  return (
    <div className="lp-applied">
      <span style={{ fontWeight: 600, color: "var(--ink)" }}>Applied on {dayMonth(appliedAt)}</span>
      <button type="button" className="lp-textbtn" onClick={onMoveBack} style={{ minHeight: 44, padding: "0 4px", fontSize: 14 }}>
        Not applied? Move back <span className="lp-sr">{title} to your matches</span>
      </button>
    </div>
  );
}
