import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { fetchJobs, type Job } from "../../api/jobs";
import { fetchMatches, fetchOtherJobs, type Match, type MatchCounts } from "../../api/matches";
import { visitorClicked, visitorClicks } from "../../lib/visitorClicks";
import { addFilterParams, filterKey, NO_FILTERS, passesFilters, type Filters } from "./filters";

const PAGE_SIZE = 30; // the first page of the visitor feed is prebuilt for this size
const PREFETCH_AFTER_MS = 300;

export type Tab = "yours" | "more" | "clicked";
export const TABS: Tab[] = ["yours", "more", "clicked"];
export type Counts = Record<Tab, number>;

interface List {
  items: (Job | Match)[];
  clickedAt: Record<string, string>; // jobId to when it was applied to, on the Applied tab
  nextCursor: string | null;
  loading: boolean;
  error: string;
  loaded: boolean; // a page has arrived
  filters: Filters; // the filters its rows passed
}

interface Page {
  items: (Job | Match)[];
  clickedAt: Record<string, string>;
  nextCursor: string | null;
  counts?: MatchCounts;
  total?: number; // the visitor feed's size, from its unfiltered first page
}

interface Options {
  enabled: boolean;
  ready: boolean; // a confirmed profile: the tabs list the user's matches
  token: string | null;
  userId: string | null;
  tab: Tab;
  query: string; // as typed: the rows already here are filtered by it at once
  q: string; // the keywords sent to the server, a moment after typing stops
  filters: Filters;
}

const blank: List = { items: [], clickedAt: {}, nextCursor: null, loading: false, error: "", loaded: false, filters: NO_FILTERS };

// A scored match: it has a ring and belongs in Yours. A More roles job saved to Applied before it was scored is a match
// with no score, and goes back to More roles like any job.
export function isMatch(job: Job | Match): job is Match & { matchScore: number } {
  return "matchScore" in job && job.matchScore !== null;
}

// The search rule the server uses too: every word typed is in the title or the company.
export function wordsMatch(job: Job, query: string): boolean {
  const text = `${job.title} ${job.company ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

// A visitor's More roles is the public feed, newest first, without the jobs they've applied to; their Applied is kept on
// their device; Yours needs a profile, so it has nothing to load. A user's tabs are their matches.
async function fetchPage(token: string | null, tab: Tab, q: string, filters: Filters, cursor: string | null): Promise<Page> {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  params.set("limit", String(PAGE_SIZE));
  if (cursor) params.set("cursor", cursor);
  addFilterParams(params, filters);
  if (token && tab === "more") {
    const page = await fetchOtherJobs(token, params);
    return { items: page.jobs, clickedAt: {}, nextCursor: page.nextCursor };
  }
  if (token) {
    const page = await fetchMatches(token, params, tab === "clicked" ? "applied" : "yours");
    const clickedAt = Object.fromEntries(page.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
    return { items: page.matches, clickedAt, nextCursor: page.nextCursor, counts: page.counts };
  }
  if (tab === "yours") return { items: [], clickedAt: {}, nextCursor: null };
  if (tab === "clicked") {
    const clicks = visitorClicks().filter(({ job }) => wordsMatch(job, q) && passesFilters(job, filters));
    return { items: clicks.map((c) => c.job), clickedAt: Object.fromEntries(clicks.map((c) => [c.job.jobId, c.at])), nextCursor: null };
  }
  const page = await fetchJobs(params);
  return {
    items: page.jobs.filter((job) => !visitorClicked(job.jobId)),
    clickedAt: {},
    nextCursor: page.nextCursor,
    total: q || cursor ? undefined : page.total,
  };
}

// Where a job goes back into a list: Yours by score, More roles newest first, Applied at the top.
function placeFor(tab: Tab, items: (Job | Match)[], job: Job | Match): number {
  if (tab === "clicked") return 0;
  const before = (other: Job | Match) =>
    tab === "yours" && isMatch(job) && isMatch(other) ? other.matchScore < job.matchScore : (other.postedAt ?? "") < (job.postedAt ?? "");
  const at = items.findIndex(before);
  return at === -1 ? items.length : at;
}

// Every tab's list for each set of filters, kept in memory once loaded, so switching tabs or filters back shows its rows
// at once; the other tabs load in the background after the first. Typing, or turning a filter on, filters the rows
// already here straight away, while the server's answer loads. The counts are kept for each set of filters.
export function useJobList({ enabled, ready, token, userId, tab, query, q, filters }: Options) {
  const who = ready && token ? `u:${userId ?? ""}` : "v";
  const fkey = filterKey(filters);
  const [lists, setLists] = useState<Record<string, List>>({});
  const [matchCounts, setMatchCounts] = useState<Record<string, { counts: MatchCounts; filters: Filters }>>({});
  const [feedTotals, setFeedTotals] = useState<Record<string, number>>({});
  const [visitorApplied, setVisitorApplied] = useState(() => visitorClicks().length);
  const latest = useRef<Record<string, number>>({});
  const live = useRef({ who, token: ready ? token : null, filters, fkey });
  live.current = { who, token: ready ? token : null, filters, fkey };
  const listsRef = useRef(lists);
  listsRef.current = lists;

  // Signing in or out starts every list afresh.
  const [listsWho, setListsWho] = useState(who);
  if (listsWho !== who) {
    setListsWho(who);
    setLists({});
    setMatchCounts({});
  }

  const keyOf = useCallback((t: Tab) => `${live.current.who}|${t}|${live.current.fkey}|`, []);

  // keep: the rows already shown stay up until the new ones are in
  const load = useCallback(async (t: Tab, words: string, cursor: string | null, keep = false) => {
    const { who: owner, token: auth, filters: on, fkey: onKey } = live.current;
    const key = `${owner}|${t}|${onKey}|${words}`;
    const run = (latest.current[key] = (latest.current[key] ?? 0) + 1);
    setLists((ls) => {
      const was = ls[key] ?? blank;
      return { ...ls, [key]: { ...(cursor || keep ? was : blank), loading: true, error: "", filters: on } };
    });
    try {
      const page = await fetchPage(auth, t, words, on, cursor);
      if (latest.current[key] !== run || live.current.who !== owner) return;
      setLists((ls) => {
        const was = ls[key] ?? blank;
        const earlier = cursor ? was.items : [];
        const known = new Set(earlier.map((item) => item.jobId));
        const next: List = {
          items: [...earlier, ...page.items.filter((item) => !known.has(item.jobId))],
          clickedAt: { ...(cursor ? was.clickedAt : {}), ...page.clickedAt },
          nextCursor: page.nextCursor,
          loading: false,
          error: "",
          loaded: true,
          filters: on,
        };
        return { ...ls, [key]: next };
      });
      const { counts, total } = page;
      if (counts) setMatchCounts((c) => ({ ...c, [onKey]: { counts, filters: on } }));
      if (total !== undefined) setFeedTotals((totals) => ({ ...totals, [onKey]: total }));
    } catch (err) {
      if (latest.current[key] !== run || live.current.who !== owner) return;
      setLists((ls) => ({ ...ls, [key]: { ...(ls[key] ?? blank), loading: false, error: errorMessage(err) } }));
    }
  }, []);

  const words = q.trim();
  const typed = query.trim();
  const baseKey = `${who}|${tab}|${fkey}|`;
  const base = lists[baseKey];
  const searched = words ? lists[`${baseKey}${words}`] : undefined;
  const unfiltered = lists[`${who}|${tab}|${filterKey(NO_FILTERS)}|`];

  // The tab's own rows, then the server's rows for the words typed.
  useEffect(() => {
    if (!enabled || listsWho !== who) return;
    if (!lists[baseKey]) void load(tab, "", null);
    if (words && !lists[`${baseKey}${words}`]) void load(tab, words, null);
  }, [enabled, listsWho, who, tab, baseKey, words, lists, load]);

  // Once the tab shown has its rows, the other tabs load, so switching to them is instant.
  const baseLoaded = !!base?.loaded;
  useEffect(() => {
    if (!enabled || !baseLoaded) return;
    const timer = setTimeout(() => {
      for (const other of TABS) if (!listsRef.current[keyOf(other)]) void load(other, "", null);
    }, PREFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [enabled, baseLoaded, who, fkey, keyOf, load]);

  // What the tab shows: its rows; with words typed, the server's answer for them once it's in, and until then the rows
  // already here that match. Filters just turned on show the tab's unfiltered rows that pass them until theirs are in.
  const shown = useMemo<List & { key: string }>(() => {
    if (searched?.loaded && words === typed) return { ...searched, key: `${baseKey}${words}` };
    const fallback = !base?.loaded && !!unfiltered?.loaded && unfiltered !== base;
    if (!typed && !fallback) return { ...(base ?? { ...blank, loading: true }), key: baseKey };
    const from = fallback ? unfiltered : (base ?? blank);
    const complete = !fallback && from.loaded && !from.nextCursor;
    return {
      ...from,
      items: from.items.filter((job) => wordsMatch(job, typed) && passesFilters(job, filters)),
      nextCursor: null,
      loading: !complete && !base?.error,
      error: fallback ? (base?.error ?? "") : "",
      key: `${baseKey}${typed}`,
    };
  }, [typed, words, base, searched, unfiltered, filters, baseKey]);

  // Until the counts for new filters are in, the tabs keep the last ones.
  const lastCounts = useRef<Counts | null>(null);
  const counts = useMemo<Counts | null>(() => {
    if (who !== "v") {
      const mine = matchCounts[fkey]?.counts;
      return mine ? { yours: mine.yours, more: mine.more, clicked: mine.applied } : lastCounts.current;
    }
    const applied = visitorApplied && visitorClicks().filter(({ job }) => passesFilters(job, filters)).length;
    const total = feedTotals[fkey];
    return { yours: 0, more: total === undefined ? (lastCounts.current?.more ?? 0) : Math.max(0, total - applied), clicked: applied };
  }, [who, fkey, filters, matchCounts, feedTotals, visitorApplied]);
  lastCounts.current = counts;

  const loadMore = useCallback(() => {
    if (!shown.nextCursor || shown.loading) return;
    void load(tab, shown.key === baseKey ? "" : words, shown.nextCursor);
  }, [shown, tab, baseKey, words, load]);

  const retry = useCallback(() => {
    const list = shown.key === baseKey ? base : searched;
    void load(tab, shown.key === baseKey ? "" : words, list?.items.length ? list.nextCursor : null);
  }, [shown.key, baseKey, base, searched, tab, words, load]);

  // A new profile: every list loads again from nothing.
  const reload = useCallback(() => {
    latest.current = {};
    setLists({});
  }, []);

  // Scores changed: every tab loads again, its rows staying up meanwhile. Resolves once the tab shown is in.
  const refresh = useCallback(async () => {
    const kept = new Set(TABS.map((t) => keyOf(t)));
    setLists((ls) => Object.fromEntries(Object.entries(ls).filter(([key]) => kept.has(key))));
    setMatchCounts((c) => (c[live.current.fkey] ? { [live.current.fkey]: c[live.current.fkey]! } : {}));
    await Promise.all(TABS.map((t) => load(t, "", null, true)));
  }, [keyOf, load]);

  // Takes a job out of a tab's lists.
  const remove = useCallback((t: Tab, jobId: string) => {
    const prefix = `${live.current.who}|${t}|`;
    setLists((ls) =>
      Object.fromEntries(
        Object.entries(ls).map(([key, l]) =>
          key.startsWith(prefix) ? [key, { ...l, items: l.items.filter((item) => item.jobId !== jobId) }] : [key, l],
        ),
      ),
    );
  }, []);

  // Puts a job into a tab's loaded lists whose words and filters it passes, where it belongs among the rows already there.
  const insert = useCallback((t: Tab, job: Job | Match, appliedAt?: string) => {
    const prefix = `${live.current.who}|${t}|`;
    setLists((ls) =>
      Object.fromEntries(
        Object.entries(ls).map(([key, l]) => {
          const words = key.slice(key.lastIndexOf("|") + 1);
          if (!key.startsWith(prefix) || !l.loaded || (words && !wordsMatch(job, words)) || !passesFilters(job, l.filters)) return [key, l];
          const rest = l.items.filter((item) => item.jobId !== job.jobId);
          const at = placeFor(t, rest, job);
          if (at === rest.length && l.nextCursor) return [key, { ...l, items: rest }]; // it belongs on a page not loaded yet
          const clickedAt = appliedAt ? { ...l.clickedAt, [job.jobId]: appliedAt } : l.clickedAt;
          return [key, { ...l, items: [...rest.slice(0, at), job, ...rest.slice(at)], clickedAt }];
        }),
      ),
    );
  }, []);

  // A job moved between tabs: their counts follow, for every set of filters it passes.
  const moveCount = useCallback((from: Tab, to: Tab, job: Job | Match) => {
    if (live.current.who === "v") {
      if (to === "clicked") setVisitorApplied((n) => n + 1);
      if (from === "clicked") setVisitorApplied((n) => Math.max(0, n - 1));
      return;
    }
    const field = (t: Tab): keyof MatchCounts => (t === "clicked" ? "applied" : t);
    setMatchCounts((all) =>
      Object.fromEntries(
        Object.entries(all).map(([key, { counts: c, filters: on }]) => [
          key,
          passesFilters(job, on)
            ? { counts: { ...c, [field(from)]: Math.max(0, c[field(from)] - 1), [field(to)]: c[field(to)] + 1 }, filters: on }
            : { counts: c, filters: on },
        ]),
      ),
    );
  }, []);

  return { list: shown, counts, loadMore, retry, reload, refresh, remove, insert, moveCount };
}

export type JobLists = ReturnType<typeof useJobList>;
