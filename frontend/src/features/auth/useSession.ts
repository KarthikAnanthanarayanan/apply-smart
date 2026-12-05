import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { AUTH_KEY, loadSupabase, mayBeSignedIn } from "../../lib/auth";

// The signed-in session, if any. A visitor with nothing stored is known to be signed out at once, without loading the
// Supabase client; it loads when a session may exist, or when one appears from signing in on another tab.
export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(() => !mayBeSignedIn());

  useEffect(() => {
    let stopped = false;
    let started = false;
    let unsubscribe = () => {};
    const start = async () => {
      if (started) return;
      started = true;
      const supabase = await loadSupabase();
      if (stopped) return;
      const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
      unsubscribe = () => data.subscription.unsubscribe();
      // Back from Google or Microsoft, this waits for the client to exchange the code for a session.
      const { data: stored } = await supabase.auth.getSession();
      if (stopped) return;
      setSession(stored.session);
      setAuthReady(true);
    };
    if (mayBeSignedIn()) void start();
    const onStorage = (event: StorageEvent) => {
      if (event.key && AUTH_KEY.test(event.key) && event.newValue) void start();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      stopped = true;
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return { session, setSession, authReady };
}
