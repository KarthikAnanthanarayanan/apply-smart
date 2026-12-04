import { useRef, type MouseEvent } from "react";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { AlertIcon, OutIcon, TargetIcon } from "../../components/Icons";
import { employmentLabel, postedText, workModeLabel } from "../../lib/jobText";
import { ScoreRing } from "./ScoreRing";
import { useCardMotion } from "./useCardMotion";

export function isMatch(job: Job | Match): job is Match {
  return "matchScore" in job;
}

interface Props {
  job: Job | Match;
  clickedOn: string | null; // "4 Dec": the day Apply was clicked, on the Applied tab
  arriving: boolean; // just scored: rises from further down with a flash
  leaving: boolean; // sliding out
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  onAddProfile: () => void; // a visitor's locked score
  locked: boolean; // a visitor's row: its score waits for a profile; a user's ungraded job shows no score at all
}

function LockedScore({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="lock" aria-label={`See your match score for ${title}. Add your profile to see it.`} onClick={onClick}>
      <svg className="lock-ring" viewBox="0 0 72 72" aria-hidden="true">
        <circle
          cx="36"
          cy="36"
          r="30"
          fill="none"
          style={{ stroke: "var(--line-strong)" }}
          strokeWidth="5"
          strokeDasharray="3 8"
          strokeLinecap="round"
        />
      </svg>
      <TargetIcon />
    </button>
  );
}

export function JobCard({ job, clickedOn, arriving, leaving, onApply, onMoveBack, onAddProfile, locked }: Props) {
  const ref = useRef<HTMLElement>(null);
  const match = isMatch(job) ? job : null;
  const { phase, shownScore } = useCardMotion(ref, `${match ? "s" : "v"}:${job.jobId}`, match?.matchScore ?? null);
  const company = job.company?.trim() ?? "";
  const tags = [
    { text: employmentLabel(job.employmentType), colour: "blue" },
    { text: workModeLabel(job.workMode), colour: "teal" },
    { text: postedText(job.postedAt), colour: job.isFresh ? "green" : "slate" },
  ].filter((tag): tag is { text: string; colour: string } => !!tag.text);
  const blockers = match?.blockers ?? [];
  // Apply opens the job's page and moves the job to Applied (useClicked), except on Applied and for a signed-in user's
  // ungraded job, where it only opens the page.
  const moves = !clickedOn && (match !== null || locked);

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
          <h3>{job.title}</h3>
          {(company || job.location) && (
            <p className="co">
              {company && (
                <>
                  <i aria-hidden="true">{company[0]!.toUpperCase()}</i>
                  <b>{company}</b>
                </>
              )}
              {company && job.location && <span className="sr">, </span>}
              {job.location && <span>{job.location}</span>}
            </p>
          )}
          {(tags.length > 0 || blockers.length > 0) && (
            <p className="meta">
              {tags.map((tag) => (
                <span key={tag.colour + tag.text} className="mc" data-c={tag.colour}>
                  {tag.text}
                </span>
              ))}
              {blockers.map((blocker) => (
                <span key={blocker} className="mc" data-c="block">
                  <AlertIcon />
                  <span className="sr">Dealbreaker: </span>
                  {blocker}
                </span>
              ))}
            </p>
          )}
        </div>
        {job.applyUrl && (
          <a
            className="apply"
            href={job.applyUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => onApply(job, e)}
            onAuxClick={(e) => e.button === 1 && onApply(job, e)}
          >
            {clickedOn ? "View job" : "Apply"}
            <span className="sr">
              {" "}
              {clickedOn ? "for" : "to"} {job.title}
              {company && ` at ${company}`}
              {` (opens ${job.listing ? "the job listing" : "the employer’s site"} in a new tab${moves ? " and moves it to Applied" : ""})`}
            </span>
            <OutIcon />
          </a>
        )}
      </div>
      {clickedOn && (
        <div className="applied">
          <strong>Applied on {clickedOn}</strong>
          <button type="button" className="textbtn" onClick={() => onMoveBack(job)}>
            Move back
          </button>
        </div>
      )}
    </article>
  );
}
