import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chipParams, type Chip } from "../../api/jobs";
import { fetchMatches, type Match } from "../../api/matches";
import { fetchProfile, type SavedProfile } from "../../api/profile";
import type { LiveScoring } from "./LiveScoringBar";
import { PAGE_SIZE, type ListState } from "./useJobList";

const POLL_MS = 3000;
const DONE_SHOWN_MS = 900;
const MAX_REFRESHED = 100;

interface Options {
  token: string | null;
  chips: Chip[];
  itemCount: number;
  setList: Dispatch<SetStateAction<ListState>>;
  onProfile: (profile: SavedProfile) => void;
}

function newIds(known: ListState["items"], fresh: Match[]): string[] {
  const knownIds = new Set(known.map((item) => item.jobId));
  return fresh.filter((m) => !knownIds.has(m.jobId)).map((m) => m.jobId);
}

export function useLiveScoring({ token, chips, itemCount, setList, onProfile }: Options) {
  const [live, setLive] = useState<LiveScoring | null>(null);
  const [arrivals, setArrivals] = useState<Set<string>>(() => new Set());
  const shownCount = useRef(itemCount);
  shownCount.current = itemCount;
  const running = !!live && !live.done;

  useEffect(() => {
    if (!running || !token) return;
    let stopped = false;
    const tick = async () => {
      try {
        const limit = Math.max(PAGE_SIZE, Math.min(MAX_REFRESHED, shownCount.current));
        const [profile, page] = await Promise.all([fetchProfile(token), fetchMatches(token, chipParams(chips, { limit: String(limit) }))]);
        if (stopped) return;
        onProfile(profile);
        setList((l) => {
          const fresh = newIds(l.items, page.matches);
          if (fresh.length) setArrivals((a) => new Set([...a, ...fresh]));
          return { ...l, items: page.matches, nextCursor: page.nextCursor, loading: false, error: "" };
        });
        setLive({ done: !profile.scoring, count: profile.matches });
      } catch {
        return;
      }
    };
    const timer = setInterval(tick, POLL_MS);
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [running, token, chips, setList, onProfile]);

  useEffect(() => {
    if (!live?.done) return;
    const timer = setTimeout(() => setLive(null), DONE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [live?.done]);

  const start = useCallback(() => {
    setArrivals(new Set());
    setLive({ done: false, count: 0 });
  }, []);
  const resume = useCallback((count: number) => setLive({ done: false, count }), []);
  const stop = useCallback(() => setLive(null), []);

  return { live, arrivals, start, resume, stop };
}
