import { useRef, type MouseEvent } from "react";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { ArrowIcon, OutIcon, TargetIcon } from "../../components/Icons";
import { employmentLabel, postedText, workModeLabel } from "../../lib/jobText";
import { ScoreRing } from "./ScoreRing";
import { useCardMotion } from "./useCardMotion";

export function isMatch(job: Job | Match): job is Match {
  return "matchScore" in job;
}

interface Props {
  job: Job | Match;
  clickedOn: string | null; // "4 Dec": the day Apply was clicked, on the Clicked tab
  arriving: boolean; // just scored: flies in from further right with a flash
  leaving: boolean; // sliding out
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  onAddProfile: () => void; // a visitor's locked score and reasons
  locked: boolean; // a visitor's card: its score and reasons wait for a profile; a user's ungraded job shows neither
}

function LockedScore({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="lock" aria-label={`See your match score for ${title}. Add your profile to see it.`} onClick={onClick}>
      <span
        style={{
          position: "relative",
          width: 56,
          height: 56,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--brand)",
        }}
      >
        <svg width="56" height="56" viewBox="0 0 72 72" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
          <circle
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: "var(--line)" }}
            strokeWidth="7"
            strokeDasharray="4 7"
            strokeLinecap="round"
          />
        </svg>
        <TargetIcon />
      </span>
      <small>Your match</small>
    </button>
  );
}

export function JobCard({ job, clickedOn, arriving, leaving, onApply, onMoveBack, onAddProfile, locked }: Props) {
  const ref = useRef<HTMLElement>(null);
  const match = isMatch(job) ? job : null;
  const { phase, shownScore } = useCardMotion(ref, `${match ? "s" : "v"}:${job.jobId}`, match?.matchScore ?? null);
  const company = job.company ?? "";
  const tags = [
    { text: employmentLabel(job.employmentType), colour: "blue" },
    { text: workModeLabel(job.workMode), colour: "teal" },
    { text: postedText(job.postedAt), colour: job.isFresh ? "green" : "slate" },
  ].filter((tag): tag is { text: string; colour: string } => !!tag.text);

  const classes = ["job", arriving && "arrive", phase !== "waiting" && "in", phase === "instant" && "instant", leaving && "leaving"];
  return (
    <article ref={ref} className={classes.filter(Boolean).join(" ")} data-id={job.jobId}>
      <div className="head">
        {match ? (
          <ScoreRing score={match.matchScore} shown={shownScore} />
        ) : (
          locked && <LockedScore title={job.title} onClick={onAddProfile} />
        )}
        <div className="jt">
          <h2>{job.title}</h2>
          <p className="co">
            <i aria-hidden="true">{(company[0] ?? "?").toUpperCase()}</i>
            <span>
              {company && <b>{company}</b>}
              {company && job.location && " · "}
              {job.location}
            </span>
          </p>
          {tags.length > 0 && (
            <p className="meta">
              {tags.map((tag) => (
                <span key={tag.colour + tag.text} className="mc" data-c={tag.colour}>
                  {tag.text}
                </span>
              ))}
            </p>
          )}
        </div>
        {job.applyUrl && (
          <a className="apply" href={job.applyUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => onApply(job, e)}>
            Apply
            <span className="sr">
              {" "}
              to {job.title}
              {company && ` at ${company}`} (opens {job.listing ? "the job listing" : "the employer’s site"} in a new tab)
            </span>
            <OutIcon />
          </a>
        )}
      </div>
      {!match && locked && (
        <div className="preview">
          <div className="blur" aria-hidden="true">
            <p>Your experience lines up with what this team is looking for in the role.</p>
            <p>One thing in the ad is worth checking against your resume before you apply.</p>
          </div>
          <button type="button" className="unlock" onClick={onAddProfile}>
            See why you’d fit <ArrowIcon />
          </button>
        </div>
      )}
      {match && (match.reasons.length > 0 || match.checks.length > 0) && (
        <div className="notes">
          {match.reasons.length > 0 && (
            <section className="fit">
              <h4>
                <span style={{ background: "var(--brand)" }} />
                Why you’d fit
              </h4>
              {match.reasons.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
            </section>
          )}
          {match.checks.length > 0 && (
            <section className="chk">
              <h4>
                <span style={{ background: "var(--amber)" }} />
                Before you apply
              </h4>
              {match.checks.map((check) => (
                <p key={check}>{check}</p>
              ))}
            </section>
          )}
        </div>
      )}
      {clickedOn && (
        <div className="applied">
          <strong>Clicked on {clickedOn}</strong>
          <button type="button" className="textbtn" onClick={() => onMoveBack(job)}>
            Move back
          </button>
        </div>
      )}
    </article>
  );
}
