import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage } from "../../api/client";
import { fetchJobs, listParams, type Job } from "../../api/jobs";
import { fetchMatches, type Match, type MatchCounts, type MatchView } from "../../api/matches";

export const PAGE_SIZE = 20;

export interface ListState {
  key: string;
  items: (Job | Match)[];
  nextCursor: string | null;
  total: number | null;
  counts: MatchCounts | null; // the user's open and applied matches, once a page of matches has loaded
  loading: boolean;
  error: string;
  retryAt: number | null; // when a rate-limited request may be retried, in epoch ms
}

interface Page {
  items: (Job | Match)[];
  nextCursor: string | null;
  total: number | null;
  counts: MatchCounts | null;
}

interface Options {
  enabled: boolean;
  ready: boolean;
  token: string | null;
  userId: string | null;
  q: string;
  view: MatchView;
}

async function fetchPage(ready: boolean, token: string | null, params: URLSearchParams, view: MatchView): Promise<Page> {
  if (ready && token) {
    const page = await fetchMatches(token, params, view);
    return { items: page.matches, nextCursor: page.nextCursor, total: null, counts: page.counts };
  }
  const page = await fetchJobs(params);
  return { items: page.jobs, nextCursor: page.nextCursor, total: page.total, counts: null };
}

function appendPage(list: ListState, page: Page, key: string, appending: boolean): ListState {
  const earlier = appending ? list.items : [];
  const seen = new Set(earlier.map((item) => item.jobId));
  const items = [...earlier, ...page.items.filter((item) => !seen.has(item.jobId))];
  return {
    key,
    items,
    nextCursor: page.nextCursor,
    total: page.total ?? list.total,
    counts: page.counts ?? list.counts,
    loading: false,
    error: "",
    retryAt: null,
  };
}

export function useJobList({ enabled, ready, token, userId, q, view }: Options) {
  const [list, setList] = useState<ListState>({
    key: "",
    items: [],
    nextCursor: null,
    total: null,
    counts: null,
    loading: true,
    error: "",
    retryAt: null,
  });
  const latest = useRef(0);
  const listKey = `${ready ? `matches:${view}` : "jobs"}|${userId ?? ""}|${q}`;

  const loadPage = useCallback(
    async (key: string, cursor: string | null) => {
      const request = ++latest.current;
      setList((l) => ({
        ...(cursor ? l : { items: [], nextCursor: null, total: null, counts: l.counts }),
        key,
        loading: true,
        error: "",
        retryAt: null,
      }));
      try {
        const params = listParams(q, PAGE_SIZE, cursor);
        const page = await fetchPage(ready, token, params, view);
        if (request !== latest.current) return;
        setList((l) => appendPage(l, page, key, !!cursor));
      } catch (err) {
        if (request !== latest.current) return;
        const wait = err instanceof ApiError ? err.retryAfterSeconds : null;
        setList((l) => ({ ...l, key, loading: false, error: errorMessage(err), retryAt: wait ? Date.now() + wait * 1000 : null }));
      }
    },
    [q, ready, token, view],
  );

  useEffect(() => {
    if (!enabled) return;
    void loadPage(listKey, null);
  }, [enabled, listKey, loadPage]);

  const current = list.key === listKey;
  return { list, setList, listKey, current, loading: list.loading || !current, loadPage };
}
