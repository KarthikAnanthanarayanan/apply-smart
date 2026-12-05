import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { fetchJobs, listParams, type Job } from "../../api/jobs";
import { fetchMatches, fetchOtherJobs, type Match, type MatchCounts } from "../../api/matches";
import { visitorClicked, visitorClicks } from "../../lib/visitorClicks";

export const PAGE_SIZE = 30; // the first page of the visitor feed is prebuilt for this size
const PREFETCH_AFTER_MS = 300;

export type Tab = "yours" | "more" | "clicked";
export const TABS: Tab[] = ["yours", "more", "clicked"];
export type Counts = Record<Tab, number>;

export interface List {
  items: (Job | Match)[];
  clickedAt: Record<string, string>; // jobId to when it was applied to, on the Applied tab
  nextCursor: string | null;
  loading: boolean;
  error: string;
  loaded: boolean; // a page has arrived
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
}

const blank: List = { items: [], clickedAt: {}, nextCursor: null, loading: false, error: "", loaded: false };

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
async function fetchPage(token: string | null, tab: Tab, q: string, cursor: string | null): Promise<Page> {
  const params = listParams(q, PAGE_SIZE, cursor);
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
    const clicks = visitorClicks().filter(({ job }) => wordsMatch(job, q));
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

// Every tab's list, kept in memory once loaded, so switching tabs shows its rows at once; the other tabs load in the
// background after the first. Typing filters the rows already here straight away, while the server's answer for the
// words loads.
export function useJobList({ enabled, ready, token, userId, tab, query, q }: Options) {
  const who = ready && token ? `u:${userId ?? ""}` : "v";
  const [lists, setLists] = useState<Record<string, List>>({});
  const [matchCounts, setMatchCounts] = useState<MatchCounts | null>(null);
  const [feedTotal, setFeedTotal] = useState<number | null>(null);
  const [visitorApplied, setVisitorApplied] = useState(() => visitorClicks().length);
  const latest = useRef<Record<string, number>>({});
  const live = useRef({ who, token: ready ? token : null });
  live.current = { who, token: ready ? token : null };
  const listsRef = useRef(lists);
  listsRef.current = lists;

  // Signing in or out starts every list afresh.
  const [listsWho, setListsWho] = useState(who);
  if (listsWho !== who) {
    setListsWho(who);
    setLists({});
    setMatchCounts(null);
  }

  const keyOf = useCallback((t: Tab, words = "") => `${live.current.who}|${t}|${words}`, []);

  // keep: the rows already shown stay up until the new ones are in
  const load = useCallback(async (t: Tab, words: string, cursor: string | null, keep = false) => {
    const { who: owner, token: auth } = live.current;
    const key = `${owner}|${t}|${words}`;
    const run = (latest.current[key] = (latest.current[key] ?? 0) + 1);
    setLists((ls) => {
      const was = ls[key] ?? blank;
      return { ...ls, [key]: { ...(cursor || keep ? was : blank), loading: true, error: "" } };
    });
    try {
      const page = await fetchPage(auth, t, words, cursor);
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
        };
        return { ...ls, [key]: next };
      });
      if (page.counts) setMatchCounts(page.counts);
      if (page.total !== undefined) setFeedTotal(page.total);
    } catch (err) {
      if (latest.current[key] !== run || live.current.who !== owner) return;
      setLists((ls) => ({ ...ls, [key]: { ...(ls[key] ?? blank), loading: false, error: errorMessage(err) } }));
    }
  }, []);

  const words = q.trim();
  const typed = query.trim();
  const baseKey = `${who}|${tab}|`;
  const base = lists[baseKey];
  const searched = words ? lists[`${who}|${tab}|${words}`] : undefined;

  // The tab's own rows, then the server's rows for the words typed.
  useEffect(() => {
    if (!enabled || listsWho !== who) return;
    if (!lists[`${who}|${tab}|`]) void load(tab, "", null);
    if (words && !lists[`${who}|${tab}|${words}`]) void load(tab, words, null);
  }, [enabled, listsWho, who, tab, words, lists, load]);

  // Once the tab shown has its rows, the other tabs load, so switching to them is instant.
  const baseLoaded = !!base?.loaded;
  useEffect(() => {
    if (!enabled || !baseLoaded) return;
    const timer = setTimeout(() => {
      for (const other of TABS) if (!listsRef.current[keyOf(other)]) void load(other, "", null);
    }, PREFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [enabled, baseLoaded, who, keyOf, load]);

  // What the tab shows: its rows; with words typed, the server's answer for them once it's in, and until then the rows
  // already here that match.
  const shown = useMemo<List & { key: string }>(() => {
    if (!typed) return { ...(base ?? { ...blank, loading: true }), key: baseKey };
    if (searched?.loaded && words === typed) return { ...searched, key: `${baseKey}${words}` };
    const from = base ?? blank;
    const complete = from.loaded && !from.nextCursor;
    return {
      ...from,
      items: from.items.filter((job) => wordsMatch(job, typed)),
      nextCursor: null,
      loading: !complete,
      error: "",
      key: `${baseKey}${typed}`,
    };
  }, [typed, words, base, searched, baseKey]);

  const counts = useMemo<Counts | null>(() => {
    if (who !== "v") return matchCounts && { yours: matchCounts.yours, more: matchCounts.more, clicked: matchCounts.applied };
    return { yours: 0, more: Math.max(0, (feedTotal ?? 0) - visitorApplied), clicked: visitorApplied };
  }, [who, matchCounts, feedTotal, visitorApplied]);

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
    const prefix = `${live.current.who}|`;
    setLists((ls) => Object.fromEntries(Object.entries(ls).filter(([key]) => key.startsWith(prefix) && key.endsWith("|"))));
    await Promise.all(TABS.map((t) => load(t, "", null, true)));
  }, [load]);

  // Takes a job out of a tab's lists.
  const remove = useCallback(
    (t: Tab, jobId: string) => {
      const prefix = `${keyOf(t)}`;
      setLists((ls) =>
        Object.fromEntries(
          Object.entries(ls).map(([key, l]) =>
            key.startsWith(prefix) ? [key, { ...l, items: l.items.filter((item) => item.jobId !== jobId) }] : [key, l],
          ),
        ),
      );
    },
    [keyOf],
  );

  // Puts a job into a tab's loaded lists, where it belongs among the rows already there.
  const insert = useCallback(
    (t: Tab, job: Job | Match, appliedAt?: string) => {
      const prefix = `${keyOf(t)}`;
      setLists((ls) =>
        Object.fromEntries(
          Object.entries(ls).map(([key, l]) => {
            const words = key.slice(prefix.length);
            if (!key.startsWith(prefix) || !l.loaded || (words && !wordsMatch(job, words))) return [key, l];
            const rest = l.items.filter((item) => item.jobId !== job.jobId);
            const at = placeFor(t, rest, job);
            if (at === rest.length && l.nextCursor) return [key, { ...l, items: rest }]; // it belongs on a page not loaded yet
            const clickedAt = appliedAt ? { ...l.clickedAt, [job.jobId]: appliedAt } : l.clickedAt;
            return [key, { ...l, items: [...rest.slice(0, at), job, ...rest.slice(at)], clickedAt }];
          }),
        ),
      );
    },
    [keyOf],
  );

  // A job moved between tabs: their counts follow.
  const moveCount = useCallback((from: Tab, to: Tab) => {
    if (live.current.who === "v") {
      if (to === "clicked") setVisitorApplied((n) => n + 1);
      if (from === "clicked") setVisitorApplied((n) => Math.max(0, n - 1));
      return;
    }
    const field = (t: Tab): keyof MatchCounts => (t === "clicked" ? "applied" : t);
    setMatchCounts((c) => c && { ...c, [field(from)]: Math.max(0, c[field(from)] - 1), [field(to)]: c[field(to)] + 1 });
  }, []);

  return { list: shown, counts, loadMore, retry, reload, refresh, remove, insert, moveCount };
}

export type JobLists = ReturnType<typeof useJobList>;
