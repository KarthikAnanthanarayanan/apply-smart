import { useRef, type MouseEvent, type RefObject } from "react";
import type { Job } from "../api/jobs";
import type { Match } from "../api/matches";
import { ArrowIcon, SearchIcon, StarIcon } from "../components/Icons";
import { Typewriter } from "../components/Typewriter";
import { headlineLines, headlineState } from "../features/jobs/headline";
import { JobCard } from "../features/jobs/JobCard";
import { ScoringBanner, type ScoringRun } from "../features/jobs/ScoringBanner";
import { Tabs } from "../features/jobs/Tabs";
import { TABS, type Tab } from "../features/jobs/useJobList";
import { dayMonth } from "../lib/format";
import { stillMotion } from "../lib/motion";

const FEED_HEADING: Record<Tab, string> = { yours: "Your jobs", more: "More roles", clicked: "Clicked jobs" };

interface Search {
  query: string;
  setQuery: (q: string) => void;
  runNow: () => void;
  clear: () => void;
}

interface Props {
  ready: boolean; // a confirmed profile
  name: string;
  search: Search;
  tab: Tab;
  onTab: (tab: Tab) => void;
  items: (Job | Match)[];
  clickedAt: Record<string, string>;
  scoring: boolean; // live scoring: cards arrive one at a time
  run: ScoringRun; // the scoring run, for the headline and the banner under it
  totalJobs: number | null;
  yours: number; // jobs in Yours
  arriving: Set<string>;
  leaving: Set<string>;
  loading: boolean;
  error: string | null;
  retry: () => void;
  sentinel: RefObject<HTMLDivElement | null>;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  goProfile: () => void;
  goHow: () => void;
}

function SearchBox({ id, search, prompt }: { id: string; search: Search; prompt: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="search" role="search">
      <SearchIcon />
      <label htmlFor={id} className="sr">
        {prompt} Search by role or company
      </label>
      <input
        ref={input}
        id={id}
        type="search"
        placeholder={prompt}
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          search.runNow();
        }}
      />
      <button
        type="button"
        className="ask"
        aria-label="Search"
        onClick={() => {
          search.runNow();
          input.current?.focus();
        }}
      >
        <ArrowIcon />
      </button>
    </div>
  );
}

function Empty({ props }: { props: Props }) {
  const { ready, tab, search, goProfile, error, retry } = props;
  if (error)
    return (
      <div className="notice">
        <h3>We couldn’t load these jobs</h3>
        <p role="alert">{error}</p>
        <button type="button" className="ghost" onClick={retry}>
          Try again
        </button>
      </div>
    );
  if (tab === "yours" && !ready)
    return (
      <div className="notice">
        <h3>See which jobs are yours</h3>
        <p>
          Add your profile and every job gets a match score, the reasons it fits, and what you can do to get that{" "}
          <u className="em-u">interview</u>.
        </p>
        <button type="button" className="choose" onClick={goProfile}>
          Add your profile
        </button>
      </div>
    );
  if (tab === "clicked")
    return (
      <div className="notice">
        <h3>Nothing clicked yet</h3>
        <p>Jobs you open with Apply land here, so you can keep track of where you’ve been.</p>
      </div>
    );
  if (search.query.trim())
    return (
      <div className="notice">
        <h3>Nothing matches that search</h3>
        <button type="button" className="ghost" onClick={search.clear}>
          Clear search
        </button>
      </div>
    );
  return (
    <div className="notice">
      <h3>Nothing here yet</h3>
      <p>
        {tab === "yours"
          ? "Nothing graded for you yet. Widen the roles on your profile to get more jobs graded."
          : "Every job is graded for you, so they’re all in Yours."}
      </p>
    </div>
  );
}

export function JobsPage(props: Props) {
  const { ready, name, search, tab, onTab, items, clickedAt, scoring, run, arriving, leaving, loading, error, sentinel } = props;
  const panel = useRef<HTMLDivElement>(null);
  const lines = headlineLines({ ready, scoring: run.running, name, totalJobs: props.totalJobs, graded: run.graded, yours: props.yours });
  const lineState = headlineState({ ready, scoring: run.running });

  const changeTab = (next: Tab) => {
    if (next === tab) return;
    const forward = TABS.indexOf(next) > TABS.indexOf(tab);
    onTab(next);
    if (stillMotion()) return;
    requestAnimationFrame(() =>
      panel.current?.animate?.(
        [
          { opacity: 0, transform: `translateX(${forward ? 16 : -16}px)` },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 240,
          easing: "cubic-bezier(.2,.8,.2,1)",
        },
      ),
    );
  };

  const showEmpty = !loading && items.length === 0 && !(scoring && tab !== "clicked");
  return (
    <>
      {ready ? (
        <section className="narrow" aria-labelledby="jobs-h">
          <div className="card jobs-card">
            <Typewriter id="jobs-h" className="title" lines={lines} state={lineState} />
            <ScoringBanner run={run} />
            <SearchBox id="q-hero" search={search} prompt="What’s your next move?" />
          </div>
        </section>
      ) : (
        <section className="narrow" aria-labelledby="up-h">
          <div className="card">
            <div className="welcome">
              <Typewriter id="up-h" className="title" lines={lines} state={lineState} />
              <p className="lede">
                <span className="lede-rest">
                  Niche roles matched to <u>your</u> profile helped <strong>78%</strong> of users land an interview.
                </span>
              </p>
              <div className="cta-row">
                <button type="button" className="choose" onClick={props.goProfile}>
                  Add your profile
                </button>
                <button type="button" className="ghost how-btn" onClick={props.goHow}>
                  <StarIcon />
                  How it works
                </button>
              </div>
            </div>
          </div>
        </section>
      )}
      <section className="feed" style={{ paddingTop: ready ? 28 : 48 }}>
        {!ready && <SearchBox id="q-feed" search={search} prompt="What’s your dream role?" />}
        <Tabs tab={tab} onTab={changeTab} />
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="list" ref={panel}>
          <h2 className="sr">{FEED_HEADING[tab]}</h2>
          {showEmpty ? (
            <Empty props={props} />
          ) : (
            items.map((job) => (
              <JobCard
                key={job.jobId}
                job={job}
                clickedOn={tab === "clicked" && clickedAt[job.jobId] ? dayMonth(clickedAt[job.jobId]!) : null}
                arriving={arriving.has(job.jobId)}
                leaving={leaving.has(job.jobId)}
                onApply={props.onApply}
                onMoveBack={props.onMoveBack}
                onAddProfile={props.goProfile}
                locked={!ready}
              />
            ))
          )}
          {error && items.length > 0 && (
            <div className="list-end">
              <button type="button" className="ghost" onClick={props.retry}>
                Try again
              </button>
            </div>
          )}
          <div ref={sentinel} aria-hidden="true" />
        </div>
      </section>
    </>
  );
}
