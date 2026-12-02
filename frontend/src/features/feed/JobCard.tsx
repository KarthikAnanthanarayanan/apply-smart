import { memo, useRef } from "react";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { useReveal } from "../../lib/useReveal";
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
}

function isMatch(job: Job | Match): job is Match {
  return "matchScore" in job;
}

export const JobCard = memo(function JobCard({ job, locked, arriving, onLocked }: Props) {
  const match = !locked && isMatch(job) ? job : null;
  const ref = useRef<HTMLElement>(null);
  const shown = useReveal(ref);
  const className = ["lp-job", arriving && "lp-arrive", shown && "is-in"].filter(Boolean).join(" ");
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
        {job.applyUrl && <ApplyLink url={job.applyUrl} title={job.title} company={job.company} />}
      </div>
      {locked && <LockedPreview onUnlock={onLocked} />}
      {match && <MatchNotes match={match} />}
    </article>
  );
});
