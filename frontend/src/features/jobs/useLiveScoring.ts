import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import type { Match, MatchCounts } from "../../api/matches";
import { readScoringStream, type ScoringEvent, type ScoringProgress } from "../../api/scoringStream";
import { stillMotion, wait } from "../../lib/motion";

export const RELEASE_MS = 90; // one card every 90ms, so they arrive one by one
const CATCH_UP_TICKS = 30; // a long queue goes out a few cards a tick, so the first screen fills within a few ticks
export const FIRST_SCREEN = 30; // the cards a page shows first: once they're out, the rest (below them) go at once
export const RETRY_MS = [1000, 2000, 4000, 8000, 8000]; // the waits before opening a dropped stream again
export const LOST = "We lost touch with your scoring run. Your matches will be here when you come back.";

const NO_PROGRESS: ScoringProgress = { scored: 0, total: 0, found: 0 };
const byScore = (a: Match, b: Match) => (b.matchScore ?? 0) - (a.matchScore ?? 0);

interface Options {
  token: string | null;
  onDone: (counts: MatchCounts) => void;
  onFailed: (error: string) => void;
}

// A scoring run, live (GET /matches/stream): progress drives the status card, and the matches join a queue as they're
// saved, best first, and are released a few at a time, so the first screen's cards come in one by one; the first event
// brings the best 30, and the rest, below them, join the list at once. A connection that drops before the run ends is opened again (the server sends the progress and the matches
// saved so far, and those already here are skipped). done ends the run once every card is out; failed ends it at once.
export function useLiveScoring({ token, onDone, onFailed }: Options) {
  const [running, setRunning] = useState(false);
  // fresh: a new profile's matches, shown only as they're released; resume: a run already going when the page opened
  // (or a profile changed), whose new matches join the list already loaded
  const [mode, setMode] = useState<"fresh" | "resume">("fresh");
  const [released, setReleased] = useState<Match[]>([]);
  const [progress, setProgress] = useState<ScoringProgress>(NO_PROGRESS);
  const [runs, setRuns] = useState(0);
  const queue = useRef<Match[]>([]);
  const shown = useRef(0); // cards released this run
  const known = useRef<Set<string>>(new Set());
  const finished = useRef<MatchCounts | null>(null);
  const gate = useRef<Promise<unknown>>(Promise.resolve()); // the stream opens once this has passed
  const callbacks = useRef({ onDone, onFailed });
  callbacks.current = { onDone, onFailed };

  const fail = useCallback((error: string) => {
    queue.current = [];
    finished.current = null;
    setRunning(false);
    callbacks.current.onFailed(error);
  }, []);

  // The stream, opened again (after a growing wait) each time it drops, until the run ends or is stopped.
  useEffect(() => {
    if (!running || !token) return;
    const controller = new AbortController();
    let heard = 0;
    const onEvent = (event: ScoringEvent) => {
      heard++;
      if (event.type === "progress") setProgress({ scored: event.scored, total: event.total, found: event.found });
      else if (event.type === "matches") {
        const fresh = event.matches.filter((m) => !known.current.has(m.jobId));
        for (const m of fresh) known.current.add(m.jobId);
        queue.current = [...queue.current, ...fresh].sort(byScore);
      } else if (event.type === "done") finished.current = event.counts;
      else fail(event.error);
    };
    void (async () => {
      try {
        await gate.current;
      } catch {
        return; // the profile wasn't saved: no run to follow
      }
      let tries = 0;
      while (!controller.signal.aborted) {
        const before = heard;
        try {
          const end = await readScoringStream(token, onEvent, controller.signal);
          if (end === "finished") return;
        } catch (err) {
          if (!controller.signal.aborted) fail(errorMessage(err));
          return;
        }
        if (controller.signal.aborted) return;
        tries = heard > before ? 0 : tries + 1;
        if (tries >= RETRY_MS.length) {
          fail(LOST);
          return;
        }
        await wait(RETRY_MS[tries]!);
      }
    })();
    return () => controller.abort();
  }, [running, token, runs, fail]);

  // Releases the next card each tick; once the run is done and every card is out, scoring's over.
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (queue.current.length) {
        const room = FIRST_SCREEN - shown.current;
        const count = stillMotion() || room <= 0 ? queue.current.length : Math.min(room, Math.ceil(queue.current.length / CATCH_UP_TICKS));
        const next = queue.current.splice(0, count);
        shown.current += next.length;
        setReleased((r) => [...r, ...next]);
        return;
      }
      const counts = finished.current;
      if (!counts) return;
      finished.current = null;
      setRunning(false);
      callbacks.current.onDone(counts);
    };
    const timer = setInterval(tick, stillMotion() ? 16 : RELEASE_MS);
    return () => clearInterval(timer);
  }, [running]);

  const begin = useCallback((next: "fresh" | "resume", after: Promise<unknown> = Promise.resolve()) => {
    queue.current = [];
    shown.current = 0;
    known.current = new Set();
    finished.current = null;
    gate.current = after;
    setMode(next);
    setReleased([]);
    setProgress(NO_PROGRESS);
    setRunning(true);
    setRuns((n) => n + 1);
  }, []);
  // A new profile: its matches start from none. after: the save the run waits for (the stream opens once it's in).
  const start = useCallback((after?: Promise<unknown>) => begin("fresh", after), [begin]);
  // A run already going when the page opened, or a changed profile: the matches already shown stay where they are.
  const resume = useCallback((after?: Promise<unknown>) => begin("resume", after), [begin]);

  const stop = useCallback(() => {
    queue.current = [];
    finished.current = null;
    setRunning(false);
    setReleased([]);
    setProgress(NO_PROGRESS);
  }, []);

  return { running, mode, released, progress, start, resume, stop };
}
