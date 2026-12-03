import type { Ref, RefObject } from "react";
import type { Job } from "../api/jobs";
import type { Match, MatchCounts, MatchView } from "../api/matches";
import { Notice } from "../components/Notice";
import { MatchTabs } from "../features/applied/MatchTabs";
import { JobCard } from "../features/feed/JobCard";
import { LiveScoringBar, type LiveScoring } from "../features/feed/LiveScoringBar";
import { SkeletonCard } from "../features/feed/SkeletonCard";
import { VisitorWelcome } from "../features/feed/VisitorWelcome";
import { NoResults } from "../features/search/NoResults";
import { SearchBox } from "../features/search/SearchBox";
import type { useSearch } from "../features/search/useSearch";
import type { DropZone } from "../features/upload/useDropZone";

interface Props {
  ready: boolean;
  jobsRead: string;
  employers: string;
  welcomeRef: Ref<HTMLDivElement>;
  drop: DropZone;
  onCreate: () => void;
  goProfile: () => void;
  search: ReturnType<typeof useSearch>;
  shown: (Job | Match)[];
  status: string;
  filtersActive: boolean;
  loading: boolean;
  error: string | null;
  retry: () => void;
  retryWaiting: boolean;
  live: LiveScoring | null;
  arrivals: Set<string>;
  sentinel: RefObject<HTMLDivElement | null>;
  matchView: MatchView;
  counts: MatchCounts | null;
  onMatchView: (view: MatchView) => void;
  leaving: Set<string>;
  onApply: (match: Match) => void;
  onMoveBack: (match: Match) => void;
}

function EmptyMatches({ props }: { props: Props }) {
  if (props.matchView === "applied") {
    return (
      <Notice
        title="Nothing applied yet"
        text="When you apply to one of your matches, it moves here so you can keep track of where you’ve applied."
        textMaxWidth={460}
      >
        <button type="button" className="lp-ghost" onClick={() => props.onMatchView("open")}>
          See your matches
        </button>
      </Notice>
    );
  }
  if (props.counts?.applied) {
    return (
      <Notice
        title="You’re all caught up"
        text="Every role we’ve matched for you so far is in Applied. We read new jobs every night, so check back tomorrow."
        textMaxWidth={460}
      >
        <button type="button" className="lp-ghost" onClick={() => props.onMatchView("applied")}>
          See what you’ve applied to
        </button>
      </Notice>
    );
  }
  return (
    <Notice
      title="No matches yet"
      text="We read new jobs every night and score them against your profile. Adding another role can widen your matches."
      textMaxWidth={460}
    >
      <button type="button" className="lp-ghost" onClick={props.goProfile}>
        Check my profile
      </button>
    </Notice>
  );
}

export function FeedPage(props: Props) {
  const { ready, search, shown } = props;
  const live = props.matchView === "open" ? props.live : null;
  const isEmpty = shown.length === 0 && !live && !props.loading && !props.error;
  const runSearch = search.runSearch;
  return (
    <>
      {ready ? (
        <section
          aria-label="Search jobs or companies"
          style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 var(--gutter)" }}
        >
          <SearchBox
            id="lp-q2"
            hero
            query={search.query}
            onQuery={search.setQuery}
            onSearchKey={search.onSearchKey}
            runSearch={runSearch}
          />
        </section>
      ) : (
        <VisitorWelcome
          cardRef={props.welcomeRef}
          drop={props.drop}
          jobsRead={props.jobsRead}
          employers={props.employers}
          onCreate={props.onCreate}
        />
      )}
      <section
        id="lp-feed"
        aria-labelledby="jobs-h"
        style={{
          maxWidth: "var(--page-max)",
          margin: "0 auto",
          boxSizing: "border-box",
          padding: ready ? "28px var(--gutter) 120px" : "48px var(--gutter) 120px",
          display: "flex",
          flexDirection: "column",
          gap: 18,
        }}
      >
        {ready ? (
          <h1 id="jobs-h" className="lp-sr">
            Your matches
          </h1>
        ) : (
          <h2 id="jobs-h" className="lp-sr">
            Jobs
          </h2>
        )}
        {ready && <MatchTabs view={props.matchView} counts={props.counts} onView={props.onMatchView} />}
        {!ready && (
          <SearchBox
            id="lp-q"
            hero={false}
            query={search.query}
            onQuery={search.setQuery}
            onSearchKey={search.onSearchKey}
            runSearch={runSearch}
          />
        )}
        <p role="status" className="lp-sr">
          {props.loading ? "Loading jobs" : props.status}
        </p>
        {isEmpty && (props.filtersActive || !ready) && <NoResults applied={search.applied} clear={search.clear} />}
        {isEmpty && ready && !props.filtersActive && <EmptyMatches props={props} />}
        {props.error && (
          <Notice title="We couldn’t load jobs" text={props.error} alert>
            <button type="button" className="lp-ghost" onClick={props.retry} disabled={props.retryWaiting}>
              Try again
            </button>
          </Notice>
        )}
        {live && <LiveScoringBar live={live} />}
        {shown.map((item) => (
          <JobCard
            key={item.jobId}
            job={item}
            locked={!ready}
            arriving={props.arrivals.has(item.jobId)}
            onLocked={props.onCreate}
            leaving={props.leaving.has(item.jobId)}
            onApply={ready && props.matchView === "open" ? props.onApply : undefined}
            onMoveBack={props.onMoveBack}
          />
        ))}
        {props.loading && !props.error && (
          <div role="status" aria-label="Loading jobs" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <SkeletonCard />
            <SkeletonCard />
            {shown.length === 0 && <SkeletonCard />}
          </div>
        )}
        <div ref={props.sentinel} aria-hidden="true" style={{ height: 1 }} />
      </section>
    </>
  );
}
