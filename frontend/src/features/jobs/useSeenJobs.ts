import { useEffect, useRef } from "react";
import { jsonBody, request } from "../../api/client";
import { readStored, writeStored } from "../../lib/storage";
import { cardOf } from "./flyToTab";

const SEEN_MS = 800; // at least half on screen this long
const FLUSH_MS = 15_000;
const SESSION_KEY = "applyahead.seen";

// Records which of the top jobs in Yours the user has looked at, for retraining the match model: a card at least half
// on screen for SEEN_MS counts as seen, once a session. Seen jobs wait in memory and go to the server in one request every
// FLUSH_MS, when the user leaves Yours, and when the page is hidden. Nothing here touches the cards or waits on the
// network, so the list and its animations never notice; a batch that fails to send is dropped.
export function useSeenJobs({ token, watching, jobIds }: { token: string | null; watching: boolean; jobIds: string[] }) {
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const buffer = useRef<string[]>([]);
  // The jobs seen this session (this tab, until it closes), so each one is sent once.
  const session = useRef<Set<string> | null>(null);
  if (!session.current) {
    try {
      session.current = new Set(JSON.parse(readStored("session", SESSION_KEY) ?? "[]") as string[]);
    } catch {
      session.current = new Set();
    }
  }

  const flush = useRef(() => {
    const ids = buffer.current.splice(0);
    const current = tokenRef.current;
    if (ids.length === 0 || !current) return;
    // keepalive lets it finish as the page goes away.
    void request("/matches/seen", { method: "POST", token: current, keepalive: true, ...jsonBody({ jobIds: ids }) }).catch(() => undefined);
  });

  // Sends what's waiting every FLUSH_MS, and when the page is hidden or closed.
  useEffect(() => {
    if (!token) return;
    const send = flush.current;
    const timer = setInterval(send, FLUSH_MS);
    const onHidden = () => {
      if (document.visibilityState === "hidden") send();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", send);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", send);
      send();
    };
  }, [token]);

  // Leaving Yours sends what's waiting.
  useEffect(() => {
    if (!watching) flush.current();
  }, [watching]);

  // Watches the top cards while Yours is showing, again as they change (live scoring fills the list as it goes).
  const top = jobIds.slice(0, 20).join(","); // only the top of Yours counts
  useEffect(() => {
    if (!token || !watching || !top || typeof IntersectionObserver === "undefined") return;
    const seen = session.current!;
    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.id;
          if (!id) continue;
          clearTimeout(timers.get(entry.target));
          timers.delete(entry.target);
          if (!entry.isIntersecting || entry.intersectionRatio < 0.5 || seen.has(id)) continue;
          timers.set(
            entry.target,
            setTimeout(() => {
              timers.delete(entry.target);
              if (seen.has(id)) return;
              seen.add(id);
              writeStored("session", SESSION_KEY, JSON.stringify([...seen])); // storage full or blocked: the count is only a little off
              buffer.current.push(id);
              observer.unobserve(entry.target);
            }, SEEN_MS),
          );
        }
      },
      { threshold: [0, 0.5] },
    );
    for (const id of top.split(",")) {
      const card = seen.has(id) ? null : cardOf(id);
      if (card) observer.observe(card);
    }
    return () => {
      observer.disconnect();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [token, watching, top]);
}
