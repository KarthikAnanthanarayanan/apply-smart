import { useEffect, useRef } from "react";
import { sendSeen } from "../../api/matches";
import { cardOf } from "./flyToTab";

export const TOP = 20; // only the top of Yours counts
export const SEEN_MS = 800; // at least half on screen this long
export const FLUSH_MS = 15_000;
const SESSION_KEY = "applyahead.seen";

// The jobs seen this session (this tab, until it closes), so each one is sent once.
function seenThisSession(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}
function remember(seen: Set<string>): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify([...seen]));
  } catch {
    // storage full or blocked: the server's counting is only a little off
  }
}

// Records which of the top jobs in Yours the user has looked at, for retraining the match model: a card at least half
// on screen for SEEN_MS counts as seen, once a session. Seen jobs wait in memory and go to the server in one request every
// FLUSH_MS, when the user leaves Yours, and when the page is hidden. Nothing here touches the cards or waits on the
// network, so the list and its animations never notice; a batch that fails to send is dropped.
export function useSeenJobs({ token, watching, jobIds }: { token: string | null; watching: boolean; jobIds: string[] }) {
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const buffer = useRef<string[]>([]);
  const session = useRef<Set<string> | null>(null);
  session.current ??= seenThisSession();

  const flush = useRef(() => {
    const ids = buffer.current.splice(0);
    const current = tokenRef.current;
    if (ids.length === 0 || !current) return;
    void sendSeen(current, ids).catch(() => undefined);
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
  const top = jobIds.slice(0, TOP).join(",");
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
              remember(seen);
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
