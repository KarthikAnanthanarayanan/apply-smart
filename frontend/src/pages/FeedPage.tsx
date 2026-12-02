import type { Ref, RefObject } from "react";
import type { Job } from "../api/jobs";
import type { Match } from "../api/matches";
import { Notice } from "../components/Notice";
import { JobCard } from "../features/feed/JobCard";
import { LiveScoringBar, type LiveScoring } from "../features/feed/LiveScoringBar";
import { SkeletonCard } from "../features/feed/SkeletonCard";
import { VisitorWelcome } from "../features/feed/VisitorWelcome";
import { NoResults } from "../features/search/NoResults";
import { SearchBox } from "../features/search/SearchBox";
import { SearchNotUnderstood } from "../features/search/SearchNotUnderstood";
import { SearchReply } from "../features/search/SearchReply";
import { SearchWaiting } from "../features/search/SearchWaiting";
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
  reply: string;
  searching: boolean;
  filtersActive: boolean;
  loading: boolean;
  error: string | null;
  retry: () => void;
  live: LiveScoring | null;
  arrivals: Set<string>;
  sentinel: RefObject<HTMLDivElement | null>;
}

export function FeedPage(props: Props) {
  const { ready, search, shown, live } = props;
  const isEmpty = shown.length === 0 && !live && !props.loading && !props.error;
  const runSearch = () => void search.runSearch();
  return (
    <>
      {ready ? (
        <section
          aria-label="Search jobs or companies"
          style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 20px" }}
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
        aria-labelledby="jobs-h"
        style={{
          maxWidth: 960,
          margin: "0 auto",
          padding: ready ? "28px 20px 120px" : "48px 20px 120px",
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
        {props.searching && <SearchWaiting asked={search.asked} />}
        {!props.searching && search.chips.length > 0 && (
          <SearchReply
            asked={search.asked}
            reply={props.reply}
            chips={search.chips}
            removeChip={search.removeChip}
            startOver={search.clear}
          />
        )}
        {!props.searching && search.asked && search.chips.length === 0 && !search.busy && shown.length > 0 && (
          <SearchNotUnderstood asked={search.asked} />
        )}
        {isEmpty && (props.filtersActive || !ready) && <NoResults trySearch={(text) => void search.runSearch(text)} clear={search.clear} />}
        {isEmpty && ready && !props.filtersActive && (
          <Notice
            title="No matches yet"
            text="We read new jobs every night and score them against your profile. Adding another role can widen your matches."
            textMaxWidth={460}
          >
            <button type="button" className="lp-ghost" onClick={props.goProfile}>
              Check my profile
            </button>
          </Notice>
        )}
        {props.error && (
          <Notice title="We couldn’t load jobs" text={props.error} alert>
            <button type="button" className="lp-ghost" onClick={props.retry}>
              Try again
            </button>
          </Notice>
        )}
        {live && <LiveScoringBar live={live} />}
        {shown.map((item) => (
          <JobCard key={item.jobId} job={item} locked={!ready} arriving={props.arrivals.has(item.jobId)} onLocked={props.onCreate} />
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
