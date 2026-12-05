import { useState, type CSSProperties } from "react";
import { TickIcon } from "../../components/Icons";

const SAY_EVERY_PCT = 10; // screen readers hear the count each time another 10% is scored

const number = (n: number) => n.toLocaleString("en-AU");

export interface ScoringRun {
  running: boolean;
  scored: number; // jobs scored so far in this run
  total: number; // jobs this run scores, 0 until the server says
  found: number; // matches saved so far
  finished: number | null; // just finished: the jobs now in Yours
}

export function percentScored(scored: number, total: number): number {
  return total ? Math.min(100, Math.round((scored / total) * 100)) : 0;
}

function doneText(found: boolean, inYours: number): { msg: string; num: string | null } {
  if (!found) return { msg: "Scoring finished. Widen the roles on your profile to see more matches.", num: null };
  return { msg: "Your shortlist is ready, best match first", num: `${number(inYours)} in Yours` };
}

// The status card under the signed-in headline while a scoring run goes: a pulsing dot, the share scored and the
// count, and a thick bar that grows from where it was with a soft light sweeping along it. When the run finishes it
// turns green with the jobs in Yours, then fades. Screen readers hear the count every 10%, not on every event.
export function ScoringBanner({ run }: { run: ScoringRun }) {
  const { running, scored, total, finished } = run;
  const share = total ? Math.min(1, scored / total) : 0;
  const pct = percentScored(scored, total);
  const [bar, setBar] = useState({ from: share, to: share });
  if (share !== bar.to) setBar({ from: Math.min(bar.to, share), to: share });
  const bucket = Math.floor(pct / SAY_EVERY_PCT);
  const [said, setSaid] = useState({ bucket, text: "Scoring your matches" });
  if (running && bucket !== said.bucket) {
    setSaid({ bucket, text: bucket ? `${number(scored)} of ${number(total)} jobs scored` : "Scoring your matches" });
  }

  if (!running && finished === null) return null;
  const done = running ? null : doneText(!!finished, finished ?? 0);
  // One element from start to finish, so its status region is in place before the totals are announced.
  return (
    <div className="scan" data-state={done ? "done" : "busy"}>
      <div className="scan-row" aria-hidden="true">
        {done ? (
          <span className="scan-tick">
            <TickIcon />
          </span>
        ) : (
          <span className="scan-dot" />
        )}
        <span className="scan-msg">{done ? done.msg : "Scoring your matches"}</span>
        {done
          ? done.num && <span className="scan-num">{done.num}</span>
          : total > 0 && (
              <span className="scan-num">
                <b>{pct}%</b> · {number(scored)} of {number(total)}
              </span>
            )}
      </div>
      {!done && (
        <div className="scan-bar" aria-hidden="true">
          <i key={bar.to} style={{ "--a": bar.from.toFixed(3), "--b": bar.to.toFixed(3) } as CSSProperties} />
        </div>
      )}
      <span className="sr" role="status">
        {done ? (done.num ? `${done.msg}. ${done.num}.` : done.msg) : said.text}
      </span>
    </div>
  );
}
