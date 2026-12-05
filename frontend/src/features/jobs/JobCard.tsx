import { memo, useRef, useState, type MouseEvent } from "react";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { OutIcon, TickIcon } from "../../components/Icons";
import { employmentLabel, postedText, workModeLabel } from "../../lib/jobText";
import { ScoreRing } from "./ScoreRing";
import { useCardMotion, useTeaserBeat } from "./useCardMotion";
import { isMatch } from "./useJobList";

interface Props {
  job: Job | Match;
  appliedOn: string | null; // "4 Dec": on the Applied tab, the day it was applied to
  arriving: boolean; // just scored: rises from further down with a flash
  leaving: boolean; // sliding out
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  onAddProfile: () => void; // a visitor's "See score"
  locked: boolean; // a visitor's row: its score waits for a profile
}

// Visitors: where the score will be, the same ring holds a question mark, with "See score" under it. It's one button
// that opens Add your profile.
function Teaser({ title, onClick }: { title: string; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const beat = useTeaserBeat(button);
  return (
    <button
      ref={button}
      type="button"
      className="tease"
      title="Add your profile to see your score"
      aria-label={`See score for ${title}. Add your profile to see it.`}
      onClick={onClick}
    >
      <span className="ring">
        <svg viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
        </svg>
        <span className="t-num" aria-hidden="true" data-n="?" />
      </span>
      <span key={beat} className={`tease-t${beat ? " beat" : ""}`}>
        See score
      </span>
    </button>
  );
}

// Every logo sits in the same rounded frame beside the company name; it loads lazily into a fixed box, so nothing moves
// when it arrives. No logo, or one that fails to load: the company's initial.
function Logo({ company, url }: { company: string; url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed)
    return (
      <span className="logo logo-none" aria-hidden="true">
        {company.charAt(0).toUpperCase()}
      </span>
    );
  return (
    <span className="logo" aria-hidden="true">
      <img src={url} alt="" width={96} height={96} loading="lazy" decoding="async" onError={() => setFailed(true)} />
    </span>
  );
}

// Two zones. Left: what the job is: a title held to two lines, the employer and location held to one, and one line of
// facts (pay, type, mode, posted) where anything unknown is simply left out. Right: the action. The same in every tab,
// however messy the data.
export const JobCard = memo(function JobCard({ job, appliedOn, arriving, leaving, onApply, onMoveBack, onAddProfile, locked }: Props) {
  const ref = useRef<HTMLElement>(null);
  const match = isMatch(job) ? job : null;
  const phase = useCardMotion(ref, `${match ? "s" : "v"}:${job.jobId}`);
  const company = job.company?.trim() ?? "";
  const type = employmentLabel(job.employmentType);
  const mode = workModeLabel(job.workMode);
  const posted = postedText(job.postedAt);
  const applied = appliedOn !== null;
  const where = job.listing ? "the job listing" : "the employer’s site";
  const chip = (place: "applied-d" | "applied-m") =>
    applied && (
      <span className={`mc ${place}`} data-c="done">
        <TickIcon />
        Applied {appliedOn}
      </span>
    );

  const classes = ["job", arriving && "arrive", phase !== "waiting" && "in", phase === "instant" && "instant", leaving && "leaving"];
  return (
    <article ref={ref} className={classes.filter(Boolean).join(" ")} data-id={job.jobId}>
      <div className="head">
        {locked ? (
          <Teaser title={job.title} onClick={onAddProfile} />
        ) : match ? (
          <ScoreRing jobId={job.jobId} score={match.matchScore} matchedTitle={match.matchedTitle} />
        ) : (
          applied && <div className="tile" aria-hidden="true" />
        )}
        <div className="jt">
          <div className="jt-top">
            <h3 title={job.title}>{job.title}</h3>
            {chip("applied-d")}
          </div>
          {(company || job.location) && (
            <p className="co">
              {company && <Logo company={company} url={job.logoUrl} />}
              <span className="co-t">
                {company && <b title={company}>{company}</b>}
                {company && job.location && <span className="sr">, </span>}
                {job.location && (
                  <span className="loc" title={job.location}>
                    {job.location}
                  </span>
                )}
              </span>
            </p>
          )}
          {(job.pay || type || mode || posted) && (
            <p className="meta">
              {job.pay && (
                <span className="pay-t">
                  <span className="sr">Pay: </span>
                  {job.pay}
                </span>
              )}
              {type && (
                <span className="mc" data-c="blue">
                  {type}
                </span>
              )}
              {mode && (
                <span className="mc" data-c="teal">
                  {mode}
                </span>
              )}
              {posted && (
                <span className="mc" data-c={job.isFresh ? "green" : "slate"}>
                  <span className="sr">Posted </span>
                  {posted}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="act">
          {job.applyUrl && (
            <a
              className={`apply${applied ? " apply-again" : ""}`}
              href={job.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => onApply(job, e)}
              onAuxClick={(e) => e.button === 1 && onApply(job, e)}
            >
              {applied ? "Open again" : "Apply"}
              <span className="sr">
                {applied ? ":" : " to"} {job.title}
                {company && ` at ${company}`} (opens {where} in a new tab)
              </span>
              <OutIcon />
            </a>
          )}
          {chip("applied-m")}
          {applied && (
            <button type="button" className="textbtn meta-undo" onClick={() => onMoveBack(job)}>
              Move back<span className="sr"> {job.title} to your jobs</span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
});
