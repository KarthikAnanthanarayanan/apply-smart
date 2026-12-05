import { useCallback, useEffect, useRef, useState } from "react";
import { listParams } from "../../api/jobs";
import { fetchMatches, type Match } from "../../api/matches";
import { fetchProfile, type SavedProfile } from "../../api/profile";
import { loadSupabase } from "../../lib/auth";
import { stillMotion } from "../../lib/motion";

const RELEASE_MS = 650;
const FETCH_DEBOUNCE_MS = 400;
const POLL_MS = 5000; // in case a Realtime message is missed
const PAGE = 100;
const MAX_PAGES = 5;

interface Options {
  token: string | null;
  userId: string | null;
  onProfile: (profile: SavedProfile) => void;
  onDone: (scored: number) => void;
}

async function openMatches(token: string): Promise<Match[]> {
  const all: Match[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result: { matches: Match[]; nextCursor: string | null } = await fetchMatches(token, listParams("", PAGE, cursor), "yours");
    all.push(...result.matches);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return all;
}

// While a scoring run is going, matches are shown as they're scored: Realtime says a batch was saved, the new
// matches join a queue, and they're released one at a time, best first, about every 650ms.
export function useLiveScoring({ token, userId, onProfile, onDone }: Options) {
  const [running, setRunning] = useState(false);
  // fresh: a new profile's matches, shown only as they're released; resume: a run already going when the page opened,
  // whose new matches join the list already loaded
  const [mode, setMode] = useState<"fresh" | "resume">("fresh");
  const [released, setReleased] = useState<Match[]>([]);
  const queue = useRef<Match[]>([]);
  const known = useRef<Set<string>>(new Set());
  const seeding = useRef(false); // the first fetch of a resumed run only notes the matches already there
  const serverDone = useRef(false);
  const callbacks = useRef({ onProfile, onDone });
  callbacks.current = { onProfile, onDone };

  // Fetches the user's open matches and queues the ones not shown yet, best first.
  useEffect(() => {
    if (!running || !token || !userId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const [profile, matches] = await Promise.all([fetchProfile(token), openMatches(token)]);
        if (stopped) return;
        callbacks.current.onProfile(profile);
        if (seeding.current) {
          seeding.current = false;
          for (const m of matches) known.current.add(m.jobId);
          serverDone.current = !profile.scoring;
          return;
        }
        const fresh = matches.filter((m) => !known.current.has(m.jobId));
        for (const m of fresh) known.current.add(m.jobId);
        queue.current = [...queue.current, ...fresh].sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
        serverDone.current = !profile.scoring;
      } catch {
        return;
      }
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), FETCH_DEBOUNCE_MS);
    };
    const subscribed = loadSupabase().then((supabase) => {
      const channel = supabase
        .channel(`job_matches:${userId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "job_matches", filter: `user_id=eq.${userId}` }, soon)
        .subscribe();
      return () => void supabase.removeChannel(channel);
    });
    const poll = setInterval(() => void refresh(), POLL_MS);
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(poll);
      void subscribed.then((unsubscribe) => unsubscribe());
    };
  }, [running, token, userId]);

  // Releases the best queued match every 650ms; once the run is over and the queue is empty, scoring is done.
  useEffect(() => {
    if (!running) return;
    const release = setInterval(
      () => {
        const next = queue.current.shift();
        if (next) {
          setReleased((r) => [...r, next]);
          return;
        }
        if (!serverDone.current) return;
        setRunning(false);
        callbacks.current.onDone(known.current.size);
      },
      stillMotion() ? 0 : RELEASE_MS,
    );
    return () => clearInterval(release);
  }, [running]);

  // A new profile was confirmed: its matches start from none.
  const begin = useCallback((next: "fresh" | "resume") => {
    queue.current = [];
    known.current = new Set();
    seeding.current = next === "resume";
    serverDone.current = false;
    setMode(next);
    setReleased([]);
    setRunning(true);
  }, []);
  const start = useCallback(() => begin("fresh"), [begin]);
  // A run was already going when the page opened: the matches saved so far stay where they are.
  const resume = useCallback(() => begin("resume"), [begin]);

  const stop = useCallback(() => {
    queue.current = [];
    setRunning(false);
    setReleased([]);
  }, []);

  return { running, mode, released, start, resume, stop };
}
