import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { chipParams, fetchJobs, type Chip, type Job } from "../../api/jobs";
import { fetchMatches, type Match } from "../../api/matches";

export const PAGE_SIZE = 20;

export interface ListState {
  key: string;
  items: (Job | Match)[];
  nextCursor: string | null;
  total: number | null;
  loading: boolean;
  error: string;
}

interface Page {
  items: (Job | Match)[];
  nextCursor: string | null;
  total: number | null;
}

interface Options {
  enabled: boolean;
  ready: boolean;
  token: string | null;
  userId: string | null;
  chips: Chip[];
}

async function fetchPage(ready: boolean, token: string | null, params: URLSearchParams): Promise<Page> {
  if (ready && token) {
    const page = await fetchMatches(token, params);
    return { items: page.matches, nextCursor: page.nextCursor, total: null };
  }
  const page = await fetchJobs(params);
  return { items: page.jobs, nextCursor: page.nextCursor, total: page.total };
}

function appendPage(list: ListState, page: Page, key: string, appending: boolean): ListState {
  const earlier = appending ? list.items : [];
  const seen = new Set(earlier.map((item) => item.jobId));
  const items = [...earlier, ...page.items.filter((item) => !seen.has(item.jobId))];
  return { key, items, nextCursor: page.nextCursor, total: page.total ?? list.total, loading: false, error: "" };
}

export function useJobList({ enabled, ready, token, userId, chips }: Options) {
  const [list, setList] = useState<ListState>({ key: "", items: [], nextCursor: null, total: null, loading: true, error: "" });
  const latest = useRef(0);
  const listKey = `${ready ? "matches" : "jobs"}|${userId ?? ""}|${JSON.stringify(chips)}`;

  const loadPage = useCallback(
    async (key: string, cursor: string | null) => {
      const request = ++latest.current;
      setList((l) => ({ ...(cursor ? l : { items: [], nextCursor: null, total: null }), key, loading: true, error: "" }));
      try {
        const params = chipParams(chips, { limit: String(PAGE_SIZE), cursor });
        const page = await fetchPage(ready, token, params);
        if (request !== latest.current) return;
        setList((l) => appendPage(l, page, key, !!cursor));
      } catch (err) {
        if (request !== latest.current) return;
        setList((l) => ({ ...l, key, loading: false, error: errorMessage(err) }));
      }
    },
    [chips, ready, token],
  );

  useEffect(() => {
    if (!enabled) return;
    void loadPage(listKey, null);
  }, [enabled, listKey, loadPage]);

  const current = list.key === listKey;
  return { list, setList, listKey, current, loading: list.loading || !current, loadPage };
}
