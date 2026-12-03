import { memo, useLayoutEffect, useRef } from "react";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { useReveal } from "../../lib/useReveal";
import { AppliedLine } from "../applied/AppliedLine";
import { ApplyLink } from "./ApplyLink";
import { CompanyLine } from "./CompanyLine";
import { LockedPreview } from "./LockedPreview";
import { LockedScore } from "./LockedScore";
import { MatchNotes } from "./MatchNotes";
import { ScoreRing } from "./ScoreRing";

interface Props {
  job: Job | Match;
  locked: boolean;
  arriving: boolean;
  onLocked: () => void;
  leaving?: boolean;
  onApply?: (match: Match) => void;
  onMoveBack?: (match: Match) => void;
}

function isMatch(job: Job | Match): job is Match {
  return "matchScore" in job;
}

export const JobCard = memo(function JobCard({ job, locked, arriving, onLocked, leaving, onApply, onMoveBack }: Props) {
  const match = !locked && isMatch(job) ? job : null;
  const ref = useRef<HTMLElement>(null);
  const shown = useReveal(ref);
  const className = ["lp-job", arriving && "lp-arrive", shown && "is-in", leaving && "lp-leave"].filter(Boolean).join(" ");
  useLayoutEffect(() => {
    if (leaving && ref.current) ref.current.style.setProperty("--h", `${ref.current.offsetHeight}px`);
  }, [leaving]);
  return (
    <article ref={ref} className={className} data-id={job.jobId} data-flash="false">
      <div className="lp-head">
        {locked ? (
          <LockedScore title={job.title} onClick={onLocked} />
        ) : (
          <ScoreRing score={match?.matchScore ?? 0} counting={shown && !!match} />
        )}
        <div style={{ flex: "1 1 0%", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          <h3
            style={{
              margin: 0,
              fontFamily: "Figtree, Inter, system-ui, sans-serif",
              fontWeight: 700,
              fontSize: 18,
              lineHeight: 1.25,
              letterSpacing: "-0.015em",
              color: "var(--ink)",
              textWrap: "balance",
            }}
          >
            {job.title}
          </h3>
          <CompanyLine job={job} />
        </div>
        {job.applyUrl && (
          <ApplyLink
            url={job.applyUrl}
            title={job.title}
            company={job.company}
            onOpen={match && onApply ? () => onApply(match) : undefined}
          />
        )}
      </div>
      {locked && <LockedPreview onUnlock={onLocked} />}
      {match && <MatchNotes match={match} />}
      {match?.appliedAt && <AppliedLine appliedAt={match.appliedAt} title={job.title} onMoveBack={() => onMoveBack?.(match)} />}
    </article>
  );
});
