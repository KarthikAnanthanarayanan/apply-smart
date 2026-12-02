import { memo, useRef, type KeyboardEvent } from "react";
import type { Job, Match } from "../lib/api";
import { ringOffset } from "../lib/format";
import { useCountUp, useReveal } from "../lib/reveal";
import { ApplyArrow, ArrowRight, SearchIcon, Sparkles } from "./Icons";

interface SearchBoxProps {
  id: string;
  hero: boolean;
  query: string;
  onQuery: (value: string) => void;
  onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  runSearch: () => void;
}

export function SearchBox({ id, hero, query, onQuery, onSearchKey, runSearch }: SearchBoxProps) {
  return (
    <div className={`lp-search ${hero ? "lp-search-hero" : "lp-search-big"}`}>
      <SearchIcon size={20} strokeWidth={2.2} slate />
      <label htmlFor={id} className="lp-sr">
        AI-powered search: describe the jobs you want, in plain words
      </label>
      <input
        id={id}
        type="search"
        placeholder="What kind of role are you after? Type a word, a sentence or a paragraph"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onSearchKey}
      />
      <span className="lp-powered" role="img" aria-label="Powered by Gemini">
        <span aria-hidden="true">Powered by</span>
        <Sparkles size={16} />
      </span>
      <button type="button" className="lp-ask" aria-label="Search" onClick={runSearch}>
        <ArrowRight />
      </button>
    </div>
  );
}

interface CardProps {
  job: Job | Match;
  locked: boolean;
  arriving: boolean;
  onLocked: () => void;
}

function isMatch(job: Job | Match): job is Match {
  return "matchScore" in job;
}

export const JobCard = memo(function JobCard({ job, locked, arriving, onLocked }: CardProps) {
  const match = !locked && isMatch(job) ? job : null;
  const score = match?.matchScore ?? 0;
  const ring = score >= 75 ? "var(--navy)" : "var(--slate)";
  const offset = ringOffset(score);
  const initial = (job.company ?? job.title).trim()[0]?.toUpperCase() ?? "?";
  const ref = useRef<HTMLElement>(null);
  const shown = useReveal(ref);
  const counted = useCountUp(score, shown && !!match);
  return (
    <article ref={ref} className={`lp-job${arriving ? " lp-arrive" : ""}${shown ? " is-in" : ""}`} data-id={job.jobId} data-flash="false">
      <div className="lp-head">
        {locked ? (
          <button type="button" className="lp-lock" onClick={onLocked} aria-label={`See your match score for ${job.title}. Create your profile to see it.`}>
            <span style={{ position: "relative", width: 56, height: 56, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="56" height="56" viewBox="0 0 72 72" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
                <circle cx="36" cy="36" r="30" fill="none" strokeWidth="7" strokeDasharray="4 7" strokeLinecap="round" style={{ stroke: "var(--line)" }} />
              </svg>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ stroke: "var(--navy)" }}>
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </span>
            <span style={{ font: "600 13px Inter, sans-serif", color: "var(--navy-deep)" }}>Your match</span>
          </button>
        ) : (
          <div className="lp-scoretile" style={{ background: "transparent" }}>
            <span style={{ position: "relative", width: 58, height: 58, display: "block" }}>
              <svg width="58" height="58" viewBox="0 0 72 72" role="img" aria-label={`Match score ${score} out of 100`}>
                <circle cx="36" cy="36" r="30" fill="none" strokeWidth="8" style={{ stroke: "var(--line)" }} />
                <circle
                  cx="36"
                  cy="36"
                  r="30"
                  fill="none"
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeDasharray="188.5 188.5"
                  strokeDashoffset={offset}
                  className="lp-ring"
                  style={{ stroke: ring, strokeOpacity: score < 50 ? 0.4 : 1, ["--off" as string]: offset }}
                  transform="rotate(-90 36 36)"
                />
              </svg>
              <span aria-hidden="true" className="lp-num" data-n={score}>
                {counted}
              </span>
            </span>
          </div>
        )}
        <div style={{ flex: "1 1 0%", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          <h3 style={{ margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, lineHeight: 1.25, letterSpacing: "-0.015em", color: "var(--ink)", textWrap: "balance" }}>
            {job.title}
          </h3>
          <p style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, fontSize: 15, color: "var(--slate)", minWidth: 0 }}>
            <span
              aria-hidden="true"
              style={{
                flex: "0 0 20px",
                width: 20,
                height: 20,
                borderRadius: "var(--r-sm)",
                background: "var(--wash)",
                color: "var(--slate)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: "Figtree, Inter, system-ui, sans-serif",
                fontWeight: 800,
                fontSize: 13,
              }}
            >
              {initial}
            </span>
            <span style={{ minWidth: 0, lineHeight: 1.35 }}>
              {job.company && <span style={{ color: "var(--ink)", fontWeight: 600 }}>{job.company}</span>}
              {job.company && job.location ? " · " : ""}
              {job.location}
            </span>
          </p>
        </div>
        {job.applyUrl && (
          <a href={job.applyUrl} target="_blank" rel="noopener noreferrer" className="lp-apply" style={{ background: "var(--brand)", borderColor: "var(--brand)", color: "var(--surface)" }}>
            Apply{" "}
            <span className="lp-sr">
              to {job.title}
              {job.company ? ` at ${job.company}` : ""} (opens the employer’s site)
            </span>
            <ApplyArrow />
          </a>
        )}
      </div>
      {locked ? (
        <div className="lp-preview">
          <div aria-hidden="true" className="lp-blur">
            <p>Your experience lines up with what this team is looking for in the role.</p>
            <p>One thing in the ad is worth checking against your resume before you apply.</p>
          </div>
          <button type="button" className="lp-unlock" onClick={onLocked}>
            See why you’d fit
            <ArrowRight size={15} strokeWidth={2.2} />
          </button>
        </div>
      ) : (
        match && (
          <div className="lp-notes lp-reveal">
            {match.reasons.length > 0 && (
              <section className="lp-fit">
                <h4>
                  <span aria-hidden="true" style={{ background: "var(--navy)" }} />
                  Why you’d fit
                </h4>
                {match.reasons.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </section>
            )}
            {match.checks.length > 0 && (
              <section className="lp-chk">
                <h4>
                  <span aria-hidden="true" style={{ background: "var(--amber)" }} />
                  Before you apply
                </h4>
                {match.checks.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </section>
            )}
          </div>
        )
      )}
    </article>
  );
});

export function SkeletonCard() {
  return (
    <div aria-hidden="true" className="lp-skel-card">
      <div className="lp-head">
        <div className="lp-skel" style={{ flex: "0 0 72px", height: 72, borderRadius: "var(--r-md)" }} />
        <div style={{ flex: "1 1 0%", display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
          <div className="lp-skel" style={{ width: "58%", height: 18 }} />
          <div className="lp-skel" style={{ width: "34%", height: 13 }} />
        </div>
        <div className="lp-skel" style={{ width: 92, height: 44, borderRadius: "var(--r-md)" }} />
      </div>
      <div className="lp-notes">
        <div className="lp-skel" style={{ flex: "1 1 260px", height: 92, borderRadius: "var(--r-md)" }} />
        <div className="lp-skel" style={{ flex: "1 1 260px", height: 92, borderRadius: "var(--r-md)" }} />
      </div>
    </div>
  );
}
