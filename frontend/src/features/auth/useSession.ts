import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { googleSignInEnabled, supabase } from "../../lib/auth";

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);

  useEffect(() => {
    const fromLink = /[?&#](code|error_description)=/.test(window.location.search + window.location.hash);
    void supabase.auth.getSession().then(({ data, error }) => {
      setSession(data.session);
      if (fromLink && (error || !data.session)) setLinkFailed(true);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    void googleSignInEnabled().then(setGoogleEnabled);
    return () => data.subscription.unsubscribe();
  }, []);

  return { session, setSession, authReady, googleEnabled, linkFailed };
}
