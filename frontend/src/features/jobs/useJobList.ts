import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage } from "../../api/client";
import { fetchJobs, listParams, type Job } from "../../api/jobs";
import { fetchMatches, fetchOtherJobs, type Match, type MatchCounts, type MatchView } from "../../api/matches";
import { visitorClicked, visitorClicks } from "../../lib/visitorClicks";

const PAGE_SIZE = 20;

export type Tab = "yours" | "more" | "clicked";
export const TABS: Tab[] = ["yours", "more", "clicked"];
const MATCH_VIEW: Record<Exclude<Tab, "more">, MatchView> = { yours: "yours", clicked: "applied" };

export interface ListState {
  key: string;
  items: (Job | Match)[];
  clickedAt: Record<string, string>; // jobId to when Apply was clicked, for the Applied tab
  nextCursor: string | null;
  counts: MatchCounts | null; // the user's matches in each tab, once a page of matches has loaded
  loading: boolean;
  error: string;
  retryAt: number | null; // when a rate-limited request may be retried, in epoch ms
}

interface Page {
  items: (Job | Match)[];
  clickedAt: Record<string, string>;
  nextCursor: string | null;
  counts: MatchCounts | null;
}

interface Options {
  enabled: boolean;
  ready: boolean; // a confirmed profile: the tabs list the user's matches
  token: string | null;
  userId: string | null;
  q: string;
  tab: Tab;
}

const empty: Page = { items: [], clickedAt: {}, nextCursor: null, counts: null };

// A visitor's More roles is the public feed, newest first, without the jobs they've clicked; their Applied is kept on
// their device; Yours needs a profile, so it has nothing to load.
async function fetchPage(options: Options, cursor: string | null): Promise<Page> {
  const { ready, token, q, tab } = options;
  if (ready && token && tab === "more") {
    const page = await fetchOtherJobs(token, listParams(q, PAGE_SIZE, cursor));
    return { items: page.jobs, clickedAt: {}, nextCursor: page.nextCursor, counts: null };
  }
  if (ready && token) {
    const page = await fetchMatches(token, listParams(q, PAGE_SIZE, cursor), MATCH_VIEW[tab === "more" ? "yours" : tab]);
    const clickedAt = Object.fromEntries(page.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
    return { items: page.matches, clickedAt, nextCursor: page.nextCursor, counts: page.counts };
  }
  if (tab === "yours") return empty;
  if (tab === "clicked") {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const clicks = visitorClicks().filter(({ job }) => words.every((w) => `${job.title} ${job.company ?? ""}`.toLowerCase().includes(w)));
    return {
      items: clicks.map((c) => c.job),
      clickedAt: Object.fromEntries(clicks.map((c) => [c.job.jobId, c.at])),
      nextCursor: null,
      counts: null,
    };
  }
  const page = await fetchJobs(listParams(q, PAGE_SIZE, cursor));
  return { items: page.jobs.filter((job) => !visitorClicked(job.jobId)), clickedAt: {}, nextCursor: page.nextCursor, counts: null };
}

export function useJobList(options: Options) {
  const { enabled, ready, userId, q, tab } = options;
  const [list, setList] = useState<ListState>({ key: "", ...empty, loading: true, error: "", retryAt: null });
  const latest = useRef(0);
  const opts = useRef(options);
  opts.current = options;
  const listKey = `${ready ? "matches" : "jobs"}|${tab}|${userId ?? ""}|${q}`;

  // keep: the rows already shown stay up until the new ones are in, rather than going back to the skeleton
  const loadPage = useCallback(async (key: string, cursor: string | null, keep = false) => {
    const request = ++latest.current;
    setList((l) => ({
      ...(cursor || (keep && l.key === key) ? l : { ...empty, counts: l.counts }),
      key,
      loading: true,
      error: "",
      retryAt: null,
    }));
    try {
      const page = await fetchPage(opts.current, cursor);
      if (request !== latest.current) return;
      setList((l) => {
        const earlier = cursor ? l.items : [];
        const known = new Set(earlier.map((item) => item.jobId));
        return {
          key,
          items: [...earlier, ...page.items.filter((item) => !known.has(item.jobId))],
          clickedAt: { ...(cursor ? l.clickedAt : {}), ...page.clickedAt },
          nextCursor: page.nextCursor,
          counts: page.counts ?? l.counts,
          loading: false,
          error: "",
          retryAt: null,
        };
      });
    } catch (err) {
      if (request !== latest.current) return;
      const wait = err instanceof ApiError ? err.retryAfterSeconds : null;
      setList((l) => ({ ...l, key, loading: false, error: errorMessage(err), retryAt: wait ? Date.now() + wait * 1000 : null }));
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void loadPage(listKey, null);
  }, [enabled, listKey, loadPage]);

  const reload = useCallback(() => void loadPage(listKey, null), [loadPage, listKey]);
  const refresh = useCallback(() => loadPage(listKey, null, true), [loadPage, listKey]);
  const current = list.key === listKey;
  return { list, setList, listKey, current, loading: list.loading || !current, loadPage, reload, refresh };
}
