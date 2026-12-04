import { useState, type CSSProperties } from "react";
import { TickIcon } from "../../components/Icons";

const SAY_EVERY = 5; // jobs between screen reader updates

const number = (n: number) => n.toLocaleString("en-AU");

export interface ScoringRun {
  running: boolean;
  graded: number; // jobs graded so far
  shortlist: number; // jobs being graded, 0 until the server says
  finished: number | null; // just finished: the jobs now in Yours
}

function doneText(shortlist: number, inYours: number): { msg: string; num: string | null } {
  if (!shortlist) return { msg: "Scoring finished. Widen the roles on your profile to see more matches.", num: null };
  return {
    msg: "Your shortlist is ready, best match first",
    num: `${number(inYours)} in Yours`,
  };
}

// Under the signed-in headline while a scoring run goes: a pulsing dot, the count and a progress bar that grows from
// where it was. When the run finishes it turns green with the jobs in Yours, then fades. Screen readers hear the count
// every few jobs, not every one.
export function ScoringBanner({ run }: { run: ScoringRun }) {
  const { running, graded, shortlist, finished } = run;
  const share = shortlist ? Math.min(1, graded / shortlist) : 0;
  const [bar, setBar] = useState({ from: share, to: share });
  if (share !== bar.to) setBar({ from: Math.min(bar.to, share), to: share });
  const bucket = Math.floor(graded / SAY_EVERY);
  const [said, setSaid] = useState({ bucket, text: "Scoring your matches" });
  if (running && bucket !== said.bucket) {
    setSaid({ bucket, text: bucket ? `${number(graded)} of ${number(shortlist)} jobs scored` : "Scoring your matches" });
  }

  if (!running && finished === null) return null;
  const done = running ? null : doneText(shortlist, finished ?? 0);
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
          : shortlist > 0 && (
              <span className="scan-num">
                {number(graded)} of {number(shortlist)}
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
