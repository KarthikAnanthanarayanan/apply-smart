import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { googleSignInEnabled, supabase } from "../../lib/auth";

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    void googleSignInEnabled().then(setGoogleEnabled);
    return () => data.subscription.unsubscribe();
  }, []);

  return { session, setSession, authReady, googleEnabled };
}
