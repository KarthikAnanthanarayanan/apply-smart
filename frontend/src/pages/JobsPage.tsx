import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import type { EmploymentType, Job, Stats, WorkMode } from "../api/jobs";
import type { Match } from "../api/matches";
import { ArrowIcon, FilterIcon, SearchIcon, StarIcon } from "../components/Icons";
import { Typewriter } from "../components/Typewriter";
import { filterCount, MODES, NO_FILTERS, STATES, toggled, TYPES, type FilterGroup, type Filters } from "../features/jobs/filters";
import { headlineLines, headlineState } from "../features/jobs/headline";
import { JobCard } from "../features/jobs/JobCard";
import { ScoringBanner, type ScoringRun } from "../features/jobs/ScoringBanner";
import { Tabs } from "../features/jobs/Tabs";
import { TABS, type Counts, type Tab } from "../features/jobs/useJobList";
import { dayMonth } from "../lib/format";
import { EMPLOYMENT, WORK_MODE } from "../lib/jobText";
import { stillMotion } from "../lib/motion";

const PHONE_MAX_PX = 420; // narrower than this, the search prompt is short so it never truncates
const STAT = 78;

interface Search {
  query: string;
  setQuery: (q: string) => void;
  runNow: () => void;
  clear: () => void;
}

// The job filters, the button that opens them and what the live region last said about them.
interface FilterBox {
  filters: Filters;
  onFilters: (filters: Filters) => void;
  kinds: Stats | null; // the work modes and employment types some job has; null while unknown, which offers them all
  button: RefObject<HTMLButtonElement | null>;
  status: string;
}

interface Props {
  ready: boolean; // a confirmed profile
  name: string;
  search: Search;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  kinds: Stats | null;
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

let statRuns = 0;

// The one number in the pitch counts up from 0 each time the Jobs page opens, once it's on screen (and, the first
// time, once the intro has finished), then lands with a small pop.
function StatPop() {
  const el = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(STAT);
  useEffect(() => {
    if (stillMotion()) return;
    // On the first visit it waits for the intro to finish, so it isn't missed.
    const wait = performance.now() + (statRuns++ === 0 ? 2400 : 600);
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
      const k = Math.min(1, (now - start) / 1700);
      setShown(Math.round(STAT * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
      else
        node.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], {
          duration: 560,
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

// The search box, with the filter button inside it and the filter panel opening under it. Escape closes the panel and
// puts focus back on its button.
function SearchBox({ id, search, prompt, box }: { id: string; search: Search; prompt: string; box: FilterBox }) {
  const input = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<"closed" | "opening" | "open" | "closing">("closed");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const open = panel === "opening" || panel === "open";
  const setOpen = (next: boolean) => {
    clearTimeout(timer.current);
    if (stillMotion()) return setPanel(next ? "open" : "closed");
    setPanel(next ? "opening" : "closing");
    // Opening waits for the panel's fade in (app.css, 240ms) to finish; closing, for its "closing" animation.
    timer.current = setTimeout(() => setPanel(next ? "open" : "closed"), next ? 300 : 160);
  };
  const { filters, onFilters, kinds } = box;
  const n = filterCount(filters);
  // Location always offers every state; work mode and job type only what some job has.
  const options: Record<FilterGroup, readonly string[]> = {
    where: STATES,
    mode: kinds ? MODES.filter((mode) => kinds.workModes.includes(mode)) : MODES,
    type: kinds ? TYPES.filter((type) => kinds.employmentTypes.includes(type)) : TYPES,
  };
  return (
    <div
      className="sf"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        setOpen(false);
        box.button.current?.focus();
      }}
    >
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
        {/* The quiet filter button: brand blue with a count while any filter is on. */}
        <button
          ref={box.button}
          type="button"
          className="ibtn fbtn"
          data-on={n > 0}
          aria-expanded={open}
          aria-controls="filters"
          aria-label={`Filters${n ? `, ${n} on` : ""}`}
          onClick={() => setOpen(!open)}
        >
          <FilterIcon />
          {n > 0 && (
            <span className="fbtn-n" aria-hidden="true">
              {n}
            </span>
          )}
        </button>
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
      <div
        id="filters"
        className={`filters${panel === "opening" ? " opening" : panel === "closing" ? " closing" : ""}`}
        role="group"
        aria-label="Filter jobs"
        hidden={panel === "closed"}
      >
        {(Object.keys(options) as FilterGroup[])
          .filter((group) => options[group].length > 0)
          .map((group) => (
            <div key={group} className="fgroup">
              <span className="flabel" id={`fl-${group}`}>
                {{ where: "Location", mode: "Work mode", type: "Job type" }[group]}
              </span>
              <div className="fchips" role="group" aria-labelledby={`fl-${group}`}>
                {options[group].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className="fchip"
                    aria-pressed={(filters[group] as string[]).includes(value)}
                    onClick={() => onFilters(toggled(filters, group, value))}
                  >
                    {group === "mode" ? WORK_MODE[value as WorkMode] : group === "type" ? EMPLOYMENT[value as EmploymentType] : value}
                  </button>
                ))}
              </div>
            </div>
          ))}
        {n > 0 && (
          <div className="ffoot">
            <button
              type="button"
              className="textbtn"
              onClick={() => {
                onFilters(NO_FILTERS);
                box.button.current?.focus({ preventScroll: true });
              }}
            >
              Clear filters
            </button>
          </div>
        )}
        <span className="sr" role="status">
          {box.status}
        </span>
      </div>
    </div>
  );
}

function Empty({ props, clearFilters }: { props: Props; clearFilters: () => void }) {
  const { ready, tab, search, goProfile, error, retry, filters } = props;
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
  if (filterCount(filters) > 0)
    return (
      <div className="notice">
        <h3>{search.query.trim() ? "Nothing matches that search with those filters" : "Nothing matches those filters"}</h3>
        <p>Try removing one, or clear them to see everything again.</p>
        <button type="button" className="ghost" onClick={clearFilters}>
          Clear filters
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
  box,
  run,
  totalJobs,
  prompt,
  goProfile,
  goHow,
}: Pick<Props, "ready" | "search" | "run" | "totalJobs" | "goProfile" | "goHow"> & { prompt: string; box: FilterBox }) {
  const lines = headlineLines({ ready, scoring: run.running, totalJobs, found: run.found });
  const lineState = headlineState({ ready, scoring: run.running });
  if (ready)
    return (
      <section className="narrow" aria-labelledby="jobs-h">
        <div className="card jobs-card">
          <Typewriter id="jobs-h" className="title" lines={lines} state={lineState} settle={!run.running} />
          <ScoringBanner run={run} />
          <SearchBox id="q-hero" search={search} prompt={prompt} box={box} />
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
  const { filters, kinds, onFilters: setFilters } = props;
  const panel = useRef<HTMLDivElement>(null);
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
  const prompt = narrow ? "Search roles" : ready && name.trim() ? "What’s your next move?" : "What’s your dream role?";

  // Once a filter has changed, a polite live region says how many jobs the tab now shows.
  const filterButton = useRef<HTMLButtonElement>(null);
  const [filtered, setFiltered] = useState(false);
  const onFilters = useCallback(
    (next: Filters) => {
      setFiltered(true);
      setFilters(next);
    },
    [setFilters],
  );
  const shownCount = counts?.[tab] ?? items.length;
  const status = filtered && !loading ? `${shownCount} ${shownCount === 1 ? "job" : "jobs"} shown` : "";
  const box = useMemo<FilterBox>(() => ({ filters, onFilters, kinds, button: filterButton, status }), [filters, onFilters, kinds, status]);

  const waitingForRows = scoring && tab !== "clicked"; // live scoring: an empty list fills as jobs are scored
  const showSkeleton = loading && items.length === 0 && !waitingForRows;
  return (
    <>
      <Top
        ready={ready}
        search={search}
        box={box}
        run={props.run}
        totalJobs={props.totalJobs}
        prompt={prompt}
        goProfile={props.goProfile}
        goHow={props.goHow}
      />
      <section className={`feed${ready ? "" : " feed-v"}`}>
        {!ready && <SearchBox id="q-feed" search={search} prompt={prompt} box={box} />}
        <Tabs
          tab={tab}
          onTab={(next) => {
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
          }}
          counts={counts}
        />
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} aria-busy={showSkeleton} className="list" ref={panel}>
          <h2 className="sr">{{ yours: "Your jobs", more: "More roles", clicked: "Applied jobs" }[tab]}</h2>
          {/* Rows held in place while the first page loads, so the list doesn't jump when the jobs arrive. */}
          {showSkeleton && (
            <>
              <p className="sr" role="status">
                Loading jobs
              </p>
              {Array.from({ length: 4 }, (_, i) => (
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
          )}
          {!loading && items.length === 0 && !waitingForRows && (
            <Empty
              props={props}
              clearFilters={() => {
                onFilters(NO_FILTERS);
                filterButton.current?.focus({ preventScroll: true });
              }}
            />
          )}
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
