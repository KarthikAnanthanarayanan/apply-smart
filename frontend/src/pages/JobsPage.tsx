import { memo, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import type { Job } from "../api/jobs";
import type { Match } from "../api/matches";
import { ArrowIcon, SearchIcon, StarIcon } from "../components/Icons";
import { Typewriter } from "../components/Typewriter";
import { headlineLines, headlineState } from "../features/jobs/headline";
import { JobCard } from "../features/jobs/JobCard";
import { ScoringBanner, type ScoringRun } from "../features/jobs/ScoringBanner";
import { Tabs } from "../features/jobs/Tabs";
import { TABS, type Counts, type Tab } from "../features/jobs/useJobList";
import { dayMonth } from "../lib/format";
import { firstName } from "../lib/jobText";
import { stillMotion } from "../lib/motion";

const FEED_HEADING: Record<Tab, string> = { yours: "Your jobs", more: "More roles", clicked: "Applied jobs" };
const PHONE_MAX_PX = 420; // narrower than this, the search prompt is short so it never truncates
const SKELETON_ROWS = 4;
const STAT = 78;
const STAT_MS = 1700;
const STAT_FIRST_WAIT_MS = 2400; // on the first visit, after the intro, so it isn't missed
const STAT_WAIT_MS = 600;
const STAT_POP_MS = 560;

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
  counts: Counts | null;
  items: (Job | Match)[];
  clickedAt: Record<string, string>;
  scoring: boolean; // live scoring: rows arrive one at a time
  run: ScoringRun; // the scoring run, for the headline and the banner under it
  totalJobs: number | null;
  arriving: Set<string>;
  leaving: Set<string>;
  loading: boolean;
  error: string | null;
  retry: () => void;
  sentinel: RefObject<HTMLDivElement | null>;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  goProfile: () => void;
  seeScore: () => void; // a visitor's "See score" on a row
  goHow: () => void;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < PHONE_MAX_PX);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setNarrow(window.innerWidth < PHONE_MAX_PX), 150);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return narrow;
}

let statRuns = 0;

// The one number in the pitch counts up from 0 each time the Jobs page opens, once it's on screen (and, the first
// time, once the intro has finished), then lands with a small pop.
function StatPop() {
  const el = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(STAT);
  useEffect(() => {
    if (stillMotion()) return;
    const wait = performance.now() + (statRuns++ === 0 ? STAT_FIRST_WAIT_MS : STAT_WAIT_MS);
    let start = 0;
    let raf = 0;
    const step = (now: number) => {
      const node = el.current;
      if (!node) return;
      if (!start) {
        const box = node.getBoundingClientRect();
        if (now < wait || document.hidden || box.bottom < 0 || box.top > window.innerHeight) {
          raf = requestAnimationFrame(step);
          return;
        }
        start = now;
      }
      const k = Math.min(1, (now - start) / STAT_MS);
      setShown(Math.round(STAT * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
      else
        node.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], {
          duration: STAT_POP_MS,
          easing: "cubic-bezier(.22,1,.36,1)",
        });
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <strong ref={el} className="stat-pop">
      {shown}%
    </strong>
  );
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

// Rows held in place while the first page loads, so the list doesn't jump when the jobs arrive.
function SkeletonRows() {
  return (
    <>
      <p className="sr" role="status">
        Loading jobs
      </p>
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <div key={i} className="skel" aria-hidden="true">
          <span className="sk-tile" />
          <span className="sk-body">
            <i className="sk-t" />
            <i className="sk-c" />
            <i className="sk-m" />
          </span>
          <span className="sk-btn" />
        </div>
      ))}
    </>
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
          Add your profile and every job gets a match score, so the ones most likely to land you an <u className="em-u">interview</u> rise
          to the top.
        </p>
        <button type="button" className="choose" onClick={goProfile}>
          Add your profile
        </button>
      </div>
    );
  if (tab === "clicked" && !search.query.trim())
    return (
      <div className="notice">
        <h3>Nothing applied to yet</h3>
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
  const why =
    tab === "yours"
      ? "No strong matches today. Check More roles, or widen the roles on your profile."
      : ready
        ? "Every job scored is in Yours."
        : "No open roles right now. New ones land every night.";
  return (
    <div className="notice">
      <h3>Nothing here yet</h3>
      <p>{why}</p>
    </div>
  );
}

// The headline card: a user's typed headline, the scoring banner and the search; a visitor's pitch.
const Top = memo(function Top({
  ready,
  search,
  run,
  totalJobs,
  prompt,
  goProfile,
  goHow,
}: Pick<Props, "ready" | "search" | "run" | "totalJobs" | "goProfile" | "goHow"> & { prompt: string }) {
  const lines = headlineLines({ ready, scoring: run.running, totalJobs, graded: run.graded });
  const lineState = headlineState({ ready, scoring: run.running });
  if (ready)
    return (
      <section className="narrow" aria-labelledby="jobs-h">
        <div className="card jobs-card">
          <Typewriter id="jobs-h" className="title" lines={lines} state={lineState} settle={!run.running} />
          <ScoringBanner run={run} />
          <SearchBox id="q-hero" search={search} prompt={prompt} />
        </div>
      </section>
    );
  return (
    <section className="narrow" aria-labelledby="up-h">
      <div className="card">
        <div className="welcome">
          <Typewriter id="up-h" className="title" lines={lines} state={lineState} settle />
          <p className="lede">
            <span className="lede-rest">
              <u>Less saturated</u> jobs scored against your profile helped <StatPop /> of users land an interview.
            </span>
          </p>
          <div className="cta-row">
            <button type="button" className="choose" onClick={goProfile}>
              Add your profile
            </button>
            <button type="button" className="ghost how-btn" onClick={goHow}>
              <StarIcon />
              Why you’re ahead
            </button>
          </div>
        </div>
      </div>
    </section>
  );
});

export function JobsPage(props: Props) {
  const { ready, name, search, tab, onTab, counts, items, clickedAt, scoring, arriving, leaving, loading, error, sentinel } = props;
  const panel = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const prompt = narrow ? "Search roles" : ready && firstName(name) ? "What’s your next move?" : "What’s your dream role?";

  const changeTab = (next: Tab) => {
    if (next === tab) return;
    const forward = TABS.indexOf(next) > TABS.indexOf(tab);
    onTab(next);
    if (stillMotion()) return;
    requestAnimationFrame(() =>
      panel.current?.animate?.(
        [
          { opacity: 0, transform: `translateX(${forward ? 12 : -12}px)` },
          { opacity: 1, transform: "none" },
        ],
        { duration: 320, easing: "cubic-bezier(.22,1,.36,1)" },
      ),
    );
  };

  const waitingForRows = scoring && tab !== "clicked"; // live scoring: an empty list fills as jobs are scored
  const showSkeleton = loading && items.length === 0 && !waitingForRows;
  const showEmpty = !loading && items.length === 0 && !waitingForRows;
  return (
    <>
      <Top
        ready={ready}
        search={search}
        run={props.run}
        totalJobs={props.totalJobs}
        prompt={prompt}
        goProfile={props.goProfile}
        goHow={props.goHow}
      />
      <section className={`feed${ready ? "" : " feed-v"}`}>
        {!ready && <SearchBox id="q-feed" search={search} prompt={prompt} />}
        <Tabs tab={tab} onTab={changeTab} counts={counts} />
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} aria-busy={showSkeleton} className="list" ref={panel}>
          <h2 className="sr">{FEED_HEADING[tab]}</h2>
          {showSkeleton && <SkeletonRows />}
          {showEmpty && <Empty props={props} />}
          {items.map((job) => (
            <JobCard
              key={job.jobId}
              job={job}
              appliedOn={tab === "clicked" && clickedAt[job.jobId] ? dayMonth(clickedAt[job.jobId]!) : null}
              arriving={arriving.has(job.jobId)}
              leaving={leaving.has(job.jobId)}
              onApply={props.onApply}
              onMoveBack={props.onMoveBack}
              onAddProfile={props.seeScore}
              locked={!ready}
            />
          ))}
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
