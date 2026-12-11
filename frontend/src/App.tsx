import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { ApiError, errorMessage, jsonBody, request } from "./api/client";
import type { Job, Stats } from "./api/jobs";
import type { Match } from "./api/matches";
import { fetchProfile, type SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Modal } from "./components/Modal";
import { callbackProblem, startSignIn, tidyAddress } from "./features/auth/signIn";
import { SignInDialog, type SignInState } from "./features/auth/SignInDialog";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn, takeStashedResume } from "./features/auth/signInReturn";
import { NO_FILTERS, passesFilters, type Filters } from "./features/jobs/filters";
import { forgetShownCards } from "./features/jobs/JobCard";
import { useClicked } from "./features/jobs/useClicked";
import { isMatch, useJobList, wordsMatch, type Tab } from "./features/jobs/useJobList";
import { useLiveScoring } from "./features/jobs/useLiveScoring";
import { useSeenJobs } from "./features/jobs/useSeenJobs";
import {
  blankDraft,
  draftAfterFailedSave,
  draftChanged,
  draftFromProfile,
  draftFromResume,
  profileFromDraft,
  type Draft,
} from "./features/profile/draft";
import { ParsingDialog, PARSING_STEPS, type ParsingState } from "./features/upload/ParsingDialog";
import { fileProblem } from "./features/upload/resumeFile";
import { AUTH_KEY, loadSupabase, mayBeSignedIn, signInCallback } from "./lib/auth";
import { initialsOf } from "./lib/format";
import { stillMotion, wait } from "./lib/motion";
import { useRoute } from "./lib/router";
import { JobsPage } from "./pages/JobsPage";

// Jobs comes with the page; the others load when first opened, or once the page has settled, so they're there in time.
const pages = {
  how: () => import("./pages/HowPage"),
  privacy: () => import("./pages/PrivacyPage"),
  add: () => import("./pages/AddProfilePage"),
  profile: () => import("./pages/ProfilePage"),
};
const HowPage = lazy(() => pages.how().then((m) => ({ default: m.HowPage })));
const PrivacyPage = lazy(() => pages.privacy().then((m) => ({ default: m.PrivacyPage })));
const AddProfilePage = lazy(() => pages.add().then((m) => ({ default: m.AddProfilePage })));
const ProfilePage = lazy(() => pages.profile().then((m) => ({ default: m.ProfilePage })));

type Dialog = ParsingState | SignInState;
// What a visitor was doing when they were asked to sign in, carried on once they have.
type Pending = { kind: "file"; file: File } | { kind: "basics" } | null;

const signInStart: SignInState = { kind: "signin", busy: null, error: "" };

export default function App() {
  const { view, go } = useRoute();
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(() => !mayBeSignedIn());
  const [toast, setToast] = useState<{ text: string; action: { label: string; run: () => void } | null; leaving: boolean } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(blankDraft);
  const [original, setOriginal] = useState<Draft>(blankDraft); // the saved profile, to tell what's changed
  const [formError, setFormError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [tab, setTab] = useState<Tab>("more");
  const [query, setQueryText] = useState("");
  const [q, setQ] = useState(""); // the keywords the lists are filtered by
  const [filters, setFilters] = useState<Filters>(NO_FILTERS); // not saved: a reload starts with none on
  const [stats, setStats] = useState<Stats | null>(null);
  const [gone, setGone] = useState<Set<string>>(() => new Set()); // clicked while live scoring
  const [finished, setFinished] = useState<number | null>(null); // a scoring run just finished: the jobs in Yours
  const [restores, setRestores] = useState(0); // drafts put back after signing in: the profile page starts afresh with each

  const opener = useRef<Element | null>(null);
  const pending = useRef<Pending>(null);
  const uploadRun = useRef(0);
  const profileSaves = useRef(0); // each save of the profile, so only the latest one's failure rolls it back
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const ready = !!session && !!saved?.profile && !reviewing;
  const hasProfile = !!session && (!!saved?.profile || reviewing);
  const meta = session?.user.user_metadata;
  const name = (meta?.full_name as string | undefined) ?? (meta?.name as string | undefined) ?? "";

  // The signed-in session, if any. A visitor with nothing stored is known to be signed out at once, without loading the
  // Supabase client; it loads when a session may exist, or when one appears from signing in on another tab.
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

  // One toast at a time: it rises in, and fades out before it goes.
  const hideToast = useCallback(() => {
    clearTimeout(toastTimer.current);
    if (stillMotion()) {
      setToast(null);
      return;
    }
    setToast((t) => (t ? { ...t, leaving: true } : t));
    toastTimer.current = setTimeout(() => setToast(null), 160);
  }, []);
  // With an action it stays long enough to read it and reach Undo.
  const showToast = useCallback(
    (text: string, action: { label: string; run: () => void } | null = null) => {
      clearTimeout(toastTimer.current);
      setToast({ text, action, leaving: false });
      toastTimer.current = setTimeout(hideToast, action ? 6000 : 4200);
    },
    [hideToast],
  );

  useEffect(() => {
    request<Stats>("/stats").then(setStats, () => setStats(null));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      const run = () => Object.values(pages).forEach((load) => void load());
      if ("requestIdleCallback" in window) requestIdleCallback(run);
      else run();
    }, 4000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const page = {
      jobs: "Jobs",
      how: "Why you’re ahead",
      profile: hasProfile ? "Your profile" : "Add your profile",
      privacy: "Privacy Policy",
    }[view];
    document.title = `${page} · ApplyAhead`;
  }, [view, hasProfile]);

  useEffect(() => setTab(ready ? "yours" : "more"), [ready]);

  useEffect(() => {
    // The rows already shown are filtered at once; the server is asked once typing pauses.
    const timer = setTimeout(() => setQ(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const search = useMemo(
    () => ({
      query,
      setQuery: setQueryText,
      runNow: () => setQ(query.trim()),
      clear: () => {
        setQueryText("");
        setQ("");
      },
    }),
    [query],
  );

  const jobs = useJobList({ enabled: loaded, ready, token, userId, tab, query, q, filters });
  const [settling, setSettling] = useState(false); // a run has ended: its rows stay up until Yours has loaded again
  // A run has ended: every tab loads again, its rows staying up meanwhile.
  const settle = () => {
    setSettling(true);
    setSaved((s) => s && { ...s, scoring: false });
    void jobs.refresh().then(() => {
      setGone(new Set());
      setSettling(false);
    });
  };
  const scoring = useLiveScoring({
    token,
    onDone: (counts) => {
      settle();
      setFinished(counts.yours);
      if (session) fetchProfile(session.access_token).then(setSaved, () => undefined); // the matches count, for How
      void import("./lib/celebrate").then((m) => m.celebrate());
    },
    onFailed: (error) => {
      settle();
      showToast(error);
    },
  });

  useEffect(() => {
    if (finished === null) return;
    const timer = setTimeout(() => setFinished(null), 5200); // the banner's fade (app.css) takes 5s
    return () => clearTimeout(timer);
  }, [finished]);
  const clicked = useClicked({
    token: ready ? token : null,
    tab,
    lists: jobs,
    showToast,
    onGone: (jobId, isGone) =>
      setGone((s) => {
        const next = new Set(s);
        if (isGone) next.add(jobId);
        else next.delete(jobId);
        return next;
      }),
  });

  const { begin: beginScoring, stop: stopScoring } = scoring;

  const resetSignedOut = useCallback(() => {
    setSaved(null);
    setResume(null);
    setFinished(null);
    setSettling(false);
    setReviewing(false);
    setDraftState(blankDraft);
    setOriginal(blankDraft);
    stopScoring();
  }, [stopScoring]);

  // Signed in: loads the profile, or the newest parsed resume to review, and picks up a scoring run already going.
  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      resetSignedOut();
      setLoaded(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [profile, latest] = await Promise.all([fetchProfile(token), fetchLatestResume(token)]);
        if (cancelled) return;
        setSaved(profile);
        setResume(latest);
        const fromResume = latest?.status === "ready" ? latest.profile : null;
        if (profile.profile) {
          const fromProfile = draftFromProfile(profile.profile);
          setDraftState(fromProfile);
          setOriginal(fromProfile);
          setReviewing(false);
          if (profile.scoring) beginScoring("resume");
        } else if (fromResume) {
          setDraftState(draftFromResume(fromResume));
          setReviewing(true);
        }
      } catch (err) {
        if (!cancelled) showToast(errorMessage(err));
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, userId, token, resetSignedOut, beginScoring, showToast]);

  // --- dialogs

  const openDialog = (next: Dialog) => {
    setDialogClosing(false);
    setDialog((current) => {
      if (!current) opener.current = document.activeElement;
      return next;
    });
  };

  const closeDialog = (after?: () => void) => {
    uploadRun.current++;
    const finish = () => {
      setDialog(null);
      setDialogClosing(false);
      if (after) {
        after();
        return;
      }
      pending.current = null;
      (opener.current as HTMLElement | null)?.focus?.({ preventScroll: true });
    };
    if (stillMotion()) {
      finish();
      return;
    }
    setDialogClosing(true);
    setTimeout(finish, 180);
  };

  // --- resume upload

  const startUpload = async (file: File, accessToken: string) => {
    const run = ++uploadRun.current;
    openDialog({ kind: "parsing", file: file.name, step: 0 });
    const ticker = setInterval(
      () => setDialog((d) => (d?.kind === "parsing" && d.step < PARSING_STEPS.length - 1 ? { ...d, step: d.step + 1 } : d)),
      stillMotion() ? 150 : 650,
    );
    try {
      const form = new FormData();
      form.append("file", file);
      await request("/resume", { method: "POST", body: form, token: accessToken });
      let status: ResumeStatus | null = null;
      for (let poll = 0; poll < 120; poll++) {
        await wait(1500);
        if (run !== uploadRun.current) return;
        status = await fetchLatestResume(accessToken);
        if (status && status.status !== "parsing") break;
      }
      if (run !== uploadRun.current) return;
      if (!status || status.status === "parsing")
        throw new ApiError("Reading your resume is taking longer than it should. Please try again.", 0);
      if (status.status === "failed" || !status.profile) {
        closeDialog(() => showToast("We couldn’t read that resume. Try another file."));
        return;
      }
      const parsed = status.profile;
      closeDialog(() =>
        go("profile", () => {
          setResume(status);
          setDraftState(draftFromResume(parsed));
          setReviewing(true);
        }),
      );
    } catch (err) {
      if (run === uploadRun.current) closeDialog(() => showToast(errorMessage(err)));
    } finally {
      clearInterval(ticker);
    }
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || dialog?.kind === "parsing") return;
    const problem = fileProblem(file);
    if (problem) {
      showToast(problem);
      return;
    }
    if (!session) {
      pending.current = { kind: "file", file };
      openDialog(signInStart);
      return;
    }
    void startUpload(file, session.access_token);
  };

  // --- confirming and saving the profile

  // Saving shows its result at once: the profile is saved as far as the page is concerned, and Jobs opens on Yours with
  // the run, which follows the stream once the save is in; the save bar becomes the scoring banner (app.css). If the save
  // fails, everything goes back as it was, the profile page returns with the draft to save again, and the toast says why.
  const submitProfile = async (kind: "create" | "confirm" | "save", accessToken: string | null = token, toSave: Draft = draft) => {
    if (toSave.roles.length === 0) {
      const problem = "Add at least one role first";
      if (kind === "create") {
        setFormError(problem);
        document.getElementById("b-role")?.focus();
      } else showToast(problem);
      return;
    }
    if (!accessToken) {
      pending.current = { kind: "basics" };
      openDialog(signInStart);
      return;
    }
    const body = profileFromDraft(toSave);
    const confirmed = draftFromProfile(body);
    const run = ++profileSaves.current;
    const before = { saved, original, reviewing };
    const saving = request("/profile/confirm", { method: "POST", token: accessToken, ...jsonBody(body) });
    // Inside the page swap, so the bar the save was made from is still in the old page's picture.
    go("jobs", () => {
      setSaved((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true }));
      setOriginal(confirmed);
      setDraftState(confirmed);
      setReviewing(false);
      setGone(new Set());
      setFinished(null);
      forgetShownCards();
      beginScoring(kind === "save" ? "resume" : "fresh", saving);
      setTab("yours");
      setQueryText("");
      setQ("");
    });
    try {
      await saving;
      if (kind === "save" && run === profileSaves.current) jobs.reload();
    } catch (err) {
      if (run !== profileSaves.current) return; // a newer save is on its way
      stopScoring();
      setSaved(before.saved);
      setOriginal(before.original);
      setReviewing(before.reviewing);
      setDraftState((shown) => draftAfterFailedSave(shown, confirmed, toSave));
      go("profile");
      showToast(errorMessage(err));
    }
  };

  // --- signing in with Google or Microsoft, then carrying on with what the visitor was doing

  // Signing in in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    forgetSignInReturn();
    const work = pending.current;
    pending.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, session.access_token);
      return;
    }
    closeDialog(() => {
      if (work?.kind === "basics") {
        void submitProfile("create", session.access_token);
        return;
      }
      go("jobs");
      showToast(`Signed in as ${session.user.email}.`);
    });
    // It reads the pending work at the moment the session arrives.
  }, [session, dialog]);

  const updateSignIn = (patch: Partial<SignInState>) => setDialog((d) => (d?.kind === "signin" ? { ...d, ...patch } : d));

  // Back from Google or Microsoft, or from their page with the browser's Back button: the visitor is put back where
  // they were, with their draft. Signed in, the upload or the profile they were saving carries on; if not, sign-in
  // opens again, saying what went wrong, to try again.
  const returnChecked = useRef(false);
  useEffect(() => {
    if (!loaded || returnChecked.current) return;
    returnChecked.current = true;
    const problem = callbackProblem(signInCallback, !!session);
    tidyAddress();
    const back = takeSignInReturn();
    if (!back) {
      if (problem) showToast(problem);
      return;
    }
    const restore = () => {
      setDraftState(back.draft);
      setRestores((n) => n + 1);
    };
    void (async () => {
      const file = back.pending === "file" ? await takeStashedResume() : null;
      const work: Pending = file ? { kind: "file", file } : back.pending === "basics" ? { kind: "basics" } : null;
      if (!session) {
        go(back.view, restore);
        pending.current = work;
        openDialog({ ...signInStart, error: problem ?? "", returning: back.returning });
        return;
      }
      if (work?.kind === "file") {
        go(back.view, restore);
        void startUpload(work.file, session.access_token);
        return;
      }
      if (work?.kind === "basics") {
        go(back.view, restore);
        void submitProfile("create", session.access_token, back.draft);
        return;
      }
      if (back.pending === "file") showToast("Signed in. Choose your resume again to upload it.");
      else showToast(`Signed in as ${session.user.email}.`);
      if (saved?.profile) go(back.view);
      else go("profile", restore);
    })();
    // Runs once, when the first load is done; it reads the page's state at that moment.
  }, [loaded]);

  // Back from the provider's page out of the browser's page cache: the buttons work again, and nothing waits for a return.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      forgetSignInReturn();
      updateSignIn({ busy: null });
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // --- the job lists

  const { list, loadMore } = jobs;
  // Scored jobs arrive in Yours; More roles lists the jobs not scored, so it's reloaded once scoring's done. When a run
  // ends, its rows stay as they are until Yours has loaded again, so the list never blinks back to the skeleton.
  const scoringHere = (scoring.running || settling) && tab === "yours";
  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !scoringHere;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (canLoadMore && entries.some((e) => e.isIntersecting)) loadMore();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [canLoadMore, loadMore, view, tab]);

  const arrived = scoring.released.filter((m) => !gone.has(m.jobId) && wordsMatch(m, query.trim()) && passesFilters(m, filters));
  let items: (Job | Match)[] = list.items;
  if (scoringHere && scoring.mode === "fresh") items = arrived;
  else if (scoringHere) {
    const known = new Set(list.items.map((item) => item.jobId));
    items = [...list.items, ...arrived.filter((m) => !known.has(m.jobId))].sort(
      (a, b) => (isMatch(b) ? b.matchScore : 0) - (isMatch(a) ? a.matchScore : 0),
    );
  }
  // Which of the top jobs in Yours the user looks at, for retraining the match model (no change on screen).
  useSeenJobs({ token: ready ? token : null, watching: view === "jobs" && tab === "yours", jobIds: items.map((item) => item.jobId) });
  // Cards that came from the stream flash as they arrive; one the list already showed (a run picked up again) doesn't.
  const arriving = useMemo(() => {
    const listed = new Set(list.items.map((item) => item.jobId));
    return new Set(scoring.released.filter((m) => !listed.has(m.jobId)).map((m) => m.jobId));
  }, [scoring.released, list.items]);

  // --- the profile bars

  const setDraft = (patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  };
  const reviewBar = view === "profile" && reviewing && !!session && !dialog;
  const saveBar = view === "profile" && ready && draftChanged(draft, original) && !dialog;

  return (
    <>
      <Header
        view={view}
        signedIn={!!session}
        initials={initialsOf(name, "Y")}
        go={go}
        onLogIn={() => {
          pending.current = null;
          openDialog({ ...signInStart, returning: true });
        }}
        onSignOut={async () => {
          await (await loadSupabase()).auth.signOut();
          resetSignedOut();
          setSession(null);
          go("jobs");
          showToast("Signed out.");
        }}
      />
      <main>
        <Hero view={view} climb={ready ? 0.78 : hasProfile ? 0.6 : 0.42} />
        <div id="view">
          <Suspense fallback={null}>
            {view === "jobs" && (
              <JobsPage
                ready={ready}
                name={name}
                search={search}
                filters={filters}
                onFilters={setFilters}
                kinds={stats}
                tab={tab}
                onTab={setTab}
                counts={jobs.counts}
                items={items}
                clickedAt={list.clickedAt}
                scoring={scoringHere}
                run={{ running: scoring.running, ...scoring.progress, finished }}
                totalJobs={stats?.jobs ?? null}
                arriving={arriving}
                leaving={clicked.leaving}
                loading={!scoringHere && list.loading}
                error={(!scoringHere && list.error) || null}
                retry={jobs.retry}
                sentinel={sentinel}
                onApply={clicked.apply}
                onMoveBack={(job) => void clicked.moveBack(job, list.clickedAt[job.jobId] ?? null)}
                goProfile={() => go("profile")}
                seeScore={() => {
                  go("profile");
                  // Once Add your profile has arrived, brings "Choose your resume" into view and sets it pulsing three
                  // times (app.css), so the next step is obvious. It takes focus too, so Enter opens the file chooser.
                  // Choosing a file stops it.
                  setTimeout(() => {
                    const button = document.querySelector<HTMLElement>(".welcome .upl");
                    if (!button) return;
                    const box = button.getBoundingClientRect();
                    if (box.top < 80 || box.bottom > window.innerHeight - 24)
                      button.scrollIntoView({ behavior: stillMotion() ? "auto" : "smooth", block: "center" });
                    button.querySelector("input")?.focus({ preventScroll: true });
                    document.documentElement.classList.add("nudge-upload");
                    const stop = (event: Event) => {
                      if (!(event.target as Element).closest?.(".upl")) return;
                      document.documentElement.classList.remove("nudge-upload");
                      document.removeEventListener("change", stop, true);
                    };
                    document.addEventListener("change", stop, true);
                  }, 700);
                }}
                goHow={() => go("how")}
              />
            )}
            {view === "how" && <HowPage stats={stats} scored={ready ? (saved?.matches ?? 0) : null} />}
            {view === "profile" && !hasProfile && (
              <AddProfilePage
                key={restores}
                draft={draft}
                setDraft={setDraft}
                error={formError}
                onFile={onFile}
                onCreate={() => void submitProfile("create")}
              />
            )}
            {view === "profile" && hasProfile && (
              <ProfilePage
                draft={draft}
                setDraft={setDraft}
                name={name}
                initials={initialsOf(name, "You")}
                hasResume={!!resume}
                resumeName={resume?.fileName ?? null}
                barShown={reviewBar || saveBar}
                onFile={onFile}
              />
            )}
            {view === "privacy" && <PrivacyPage go={go} />}
          </Suspense>
        </div>
      </main>
      <footer className="footer">
        <nav aria-label="Legal">
          <a
            className="flink"
            href="#privacy"
            onClick={(e) => {
              e.preventDefault();
              go("privacy");
            }}
          >
            Privacy Policy
          </a>
        </nav>
        <p>© 2026 ApplyAhead</p>
      </footer>
      {(reviewBar || saveBar) && (
        <div className="fbar-wrap" key={reviewBar ? "review" : "save"}>
          <div className="fbar" role="region" aria-label="Actions">
            {reviewBar ? (
              <>
                <span>Looks right?</span>
                <button type="button" className="choose" onClick={() => void submitProfile("confirm")}>
                  Find my matches
                </button>
              </>
            ) : (
              <>
                <span>You have unsaved changes</span>
                <button
                  type="button"
                  className="ghost dark"
                  onClick={() => {
                    setDraftState(original);
                    setFormError("");
                  }}
                >
                  Discard
                </button>
                <button type="button" className="choose" onClick={() => void submitProfile("save")}>
                  Save and rescore
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {toast && (
        <div className={`toast${toast.leaving ? " out" : ""}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-btn"
              onClick={() => {
                toast.action?.run();
                hideToast();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
      {dialog && (
        <Modal closing={dialogClosing} closable={dialog.kind !== "parsing"} focusKey={dialog.kind} onClose={() => closeDialog()}>
          {dialog.kind === "parsing" && <ParsingDialog state={dialog} employers={stats?.employers ?? null} />}
          {dialog.kind === "signin" && (
            <SignInDialog
              state={dialog}
              onProvider={async (provider) => {
                // The browser leaves for the provider. What the visitor was doing is saved first, so it can carry on when
                // they're back.
                updateSignIn({ busy: provider, error: "" });
                const work = pending.current;
                await saveSignInReturn(
                  { view, draft, pending: work?.kind ?? null, returning: !!dialog.returning },
                  work?.kind === "file" ? work.file : null,
                );
                const error = await startSignIn(provider);
                if (!error) return;
                forgetSignInReturn();
                updateSignIn({ busy: null, error });
              }}
              onClose={() => closeDialog()}
            />
          )}
        </Modal>
      )}
    </>
  );
}
