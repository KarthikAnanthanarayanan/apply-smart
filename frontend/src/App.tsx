import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { errorMessage } from "./api/client";
import { fetchStats, type Job, type Stats } from "./api/jobs";
import type { Match, MatchCounts } from "./api/matches";
import { confirmProfile, fetchProfile, type SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { FloatingBar } from "./components/FloatingBar";
import { Header } from "./components/Header";
import { climbTarget, Hero } from "./components/Hero";
import { Modal } from "./components/Modal";
import { SiteFooter } from "./components/SiteFooter";
import { Toast } from "./components/Toast";
import { callbackProblem, startSignIn, tidyAddress, type Provider } from "./features/auth/signIn";
import { SignInDialog, type SignInState } from "./features/auth/SignInDialog";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn, takeStashedResume } from "./features/auth/signInReturn";
import { useSession } from "./features/auth/useSession";
import { NO_FILTERS, passesFilters, type Filters } from "./features/jobs/filters";
import { forgetShownCards } from "./features/jobs/useCardMotion";
import { useClicked } from "./features/jobs/useClicked";
import { nudgeUpload } from "./features/upload/nudge";
import { useInfiniteScroll } from "./features/jobs/useInfiniteScroll";
import { isMatch, useJobList, wordsMatch, type Tab } from "./features/jobs/useJobList";
import { useLiveScoring } from "./features/jobs/useLiveScoring";
import { useSeenJobs } from "./features/jobs/useSeenJobs";
import {
  blankDraft,
  draftAfterFailedSave,
  draftChanged,
  draftFromProfile,
  draftFromResume,
  draftProblem,
  profileFromDraft,
  type Draft,
} from "./features/profile/draft";
import { ParsingDialog, PARSING_STEPS, type ParsingState } from "./features/upload/ParsingDialog";
import { uploadAndRead } from "./features/upload/readResume";
import { fileProblem } from "./features/upload/resumeFile";
import { loadSupabase, signInCallback } from "./lib/auth";
import { initialsOf } from "./lib/format";
import { stillMotion } from "./lib/motion";
import { useRoute, type View } from "./lib/router";
import { useToast } from "./lib/useToast";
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
const PREFETCH_AFTER_MS = 4000;

function prefetchPages(): () => void {
  const timer = setTimeout(() => {
    const run = () => Object.values(pages).forEach((load) => void load());
    if ("requestIdleCallback" in window) requestIdleCallback(run);
    else run();
  }, PREFETCH_AFTER_MS);
  return () => clearTimeout(timer);
}

type Dialog = ParsingState | SignInState;
// What a visitor was doing when they were asked to sign in, carried on once they have.
type Pending = { kind: "file"; file: File } | { kind: "basics" } | null;

const UNREADABLE = "We couldn’t read that resume. Try another file.";
const SEARCH_DELAY_MS = 300; // the rows already shown are filtered at once; the server is asked once typing pauses
const DIALOG_CLOSE_MS = 180;
const FINISHED_SHOWN_MS = 5200; // the banner's fade (app.css) takes 5s
const signInStart: SignInState = { kind: "signin", busy: null, error: "" };

function pageTitle(view: View, hasProfile: boolean): string {
  const page = {
    jobs: "Jobs",
    how: "Why you’re ahead",
    profile: hasProfile ? "Your profile" : "Add your profile",
    privacy: "Privacy Policy",
  }[view];
  return `${page} · ApplyAhead`;
}

function userName(session: Session | null): string {
  const meta = session?.user.user_metadata;
  return (meta?.full_name as string | undefined) ?? (meta?.name as string | undefined) ?? "";
}

export default function App() {
  const { view, go } = useRoute();
  const { session, setSession, authReady } = useSession();
  const { toast, showToast, hideToast } = useToast();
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
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const ready = !!session && !!saved?.profile && !reviewing;
  const hasProfile = !!session && (!!saved?.profile || reviewing);
  const name = userName(session);

  useEffect(() => {
    fetchStats().then(setStats, () => setStats(null));
  }, []);

  useEffect(prefetchPages, []);

  useEffect(() => {
    document.title = pageTitle(view, hasProfile);
  }, [view, hasProfile]);

  useEffect(() => setTab(ready ? "yours" : "more"), [ready]);

  useEffect(() => {
    const timer = setTimeout(() => setQ(query.trim()), SEARCH_DELAY_MS);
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
  const kinds = useMemo(() => stats && { workModes: stats.workModes, employmentTypes: stats.employmentTypes }, [stats]);
  const { reload, refresh } = jobs;
  const [settling, setSettling] = useState(false); // a run has ended: its rows stay up until Yours has loaded again
  // A run has ended: every tab loads again, its rows staying up meanwhile.
  const settle = useCallback(() => {
    setSettling(true);
    setSaved((s) => s && { ...s, scoring: false });
    void refresh().then(() => {
      setGone(new Set());
      setSettling(false);
    });
  }, [refresh]);
  const onScored = useCallback(
    (counts: MatchCounts) => {
      settle();
      setFinished(counts.yours);
      const current = sessionRef.current;
      if (current) fetchProfile(current.access_token).then(setSaved, () => undefined); // the matches count, for How
      void import("./lib/celebrate").then((m) => m.celebrate());
    },
    [settle],
  );
  const onScoringFailed = useCallback(
    (error: string) => {
      settle();
      showToast(error);
    },
    [settle, showToast],
  );
  const scoring = useLiveScoring({ token, onDone: onScored, onFailed: onScoringFailed });

  useEffect(() => {
    if (finished === null) return;
    const timer = setTimeout(() => setFinished(null), FINISHED_SHOWN_MS);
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

  const { start: startScoring, resume: resumeScoring, stop: stopScoring } = scoring;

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
          if (profile.scoring) resumeScoring();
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
  }, [authReady, userId, token, resetSignedOut, resumeScoring, showToast]);

  // --- dialogs

  const openDialog = useCallback((next: Dialog) => {
    setDialogClosing(false);
    setDialog((current) => {
      if (!current) opener.current = document.activeElement;
      return next;
    });
  }, []);

  const closeDialog = useCallback((after?: () => void) => {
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
    setTimeout(finish, DIALOG_CLOSE_MS);
  }, []);

  // --- resume upload

  const startUpload = useCallback(
    async (file: File, accessToken: string) => {
      const run = ++uploadRun.current;
      const stillWanted = () => run === uploadRun.current;
      openDialog({ kind: "parsing", file: file.name, step: 0 });
      const ticker = setInterval(
        () => setDialog((d) => (d?.kind === "parsing" && d.step < PARSING_STEPS.length - 1 ? { ...d, step: d.step + 1 } : d)),
        stillMotion() ? 150 : 650,
      );
      try {
        const status = await uploadAndRead(accessToken, file, stillWanted);
        if (!status) return;
        if (status.status === "failed" || !status.profile) {
          closeDialog(() => showToast(UNREADABLE));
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
        if (stillWanted()) closeDialog(() => showToast(errorMessage(err)));
      } finally {
        clearInterval(ticker);
      }
    },
    [openDialog, closeDialog, showToast, go],
  );

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || dialog?.kind === "parsing") return;
    const problem = fileProblem(file);
    if (problem) {
      showToast(problem);
      return;
    }
    const current = sessionRef.current;
    if (!current) {
      pending.current = { kind: "file", file };
      openDialog(signInStart);
      return;
    }
    void startUpload(file, current.access_token);
  };

  // --- confirming and saving the profile

  // Saving shows its result at once: the profile is saved as far as the page is concerned, and Jobs (for a new profile)
  // starts showing the run, which follows the stream once the save is in. If the save fails, everything goes back as it
  // was (a new profile returns to the page it was confirmed on, with its draft) and the toast says why.
  const submitProfile = async (kind: "create" | "confirm" | "save", accessToken: string | null = token, toSave: Draft = draft) => {
    const problem = draftProblem(toSave);
    if (problem) {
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
    const request = confirmProfile(accessToken, body);
    setSaved((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true, shortlist: s?.shortlist ?? 0 }));
    setOriginal(confirmed);
    setDraftState(confirmed);
    setReviewing(false);
    setGone(new Set());
    setFinished(null);
    forgetShownCards();
    if (kind === "save") {
      resumeScoring(request);
      showToast("Saved. Your jobs have been rescored.");
    } else {
      startScoring(request);
      go("jobs", () => {
        setTab("yours");
        setQueryText("");
        setQ("");
      });
    }
    try {
      await request;
      if (kind === "save" && run === profileSaves.current) reload();
    } catch (err) {
      if (run !== profileSaves.current) return; // a newer save is on its way
      stopScoring();
      setSaved(before.saved);
      setOriginal(before.original);
      setReviewing(before.reviewing);
      setDraftState((shown) => draftAfterFailedSave(kind, shown, kind === "save" ? confirmed : toSave, before.original));
      if (kind !== "save") go("profile");
      showToast(errorMessage(err));
    }
  };

  // --- signing in with Google or Microsoft, then carrying on with what the visitor was doing

  const signedIn = (next: Session) => {
    forgetSignInReturn();
    const work = pending.current;
    pending.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, next.access_token);
      return;
    }
    closeDialog(() => {
      if (work?.kind === "basics") {
        void submitProfile("create", next.access_token);
        return;
      }
      go("jobs");
      showToast(`Signed in as ${next.user.email}.`);
    });
  };

  // Signing in in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    signedIn(session);
    // signedIn isn't a dependency: it reads the pending work at the moment the session arrives.
  }, [session, dialog]);

  const updateSignIn = (patch: Partial<SignInState>) => setDialog((d) => (d?.kind === "signin" ? { ...d, ...patch } : d));

  // The browser leaves for the provider. What the visitor was doing is saved first, so it can carry on when they're back.
  const signInWith = async (provider: Provider) => {
    if (dialog?.kind !== "signin" || dialog.busy) return;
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
  };

  // Back from Google or Microsoft, or from their page with the browser's Back button: the visitor is put back where
  // they were, with their draft. Signed in, the upload or the profile they were saving carries on; if not, sign-in
  // opens again, saying what went wrong, to try again.
  const returnChecked = useRef(false);
  useEffect(() => {
    if (!loaded || returnChecked.current) return;
    returnChecked.current = true;
    const current = sessionRef.current;
    const problem = callbackProblem(signInCallback, !!current);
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
      if (!current) {
        go(back.view, restore);
        pending.current = work;
        openDialog({ ...signInStart, error: problem ?? "", returning: back.returning });
        return;
      }
      if (work?.kind === "file") {
        go(back.view, restore);
        void startUpload(work.file, current.access_token);
        return;
      }
      if (work?.kind === "basics") {
        go(back.view, restore);
        void submitProfile("create", current.access_token, back.draft);
        return;
      }
      if (back.pending === "file") showToast("Signed in. Choose your resume again to upload it.");
      else showToast(`Signed in as ${current.user.email}.`);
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
      setDialog((d) => (d?.kind === "signin" ? { ...d, busy: null } : d));
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // --- account

  const signOutLocally = async () => {
    const supabase = await loadSupabase();
    await supabase.auth.signOut();
    resetSignedOut();
    setSession(null);
  };

  const signOut = async () => {
    await signOutLocally();
    go("jobs");
    showToast("Signed out.");
  };

  // --- the job lists

  const { list, loadMore } = jobs;
  // Scored jobs arrive in Yours; More roles lists the jobs not scored, so it's reloaded once scoring's done. When a run
  // ends, its rows stay as they are until Yours has loaded again, so the list never blinks back to the skeleton.
  const scoringHere = (scoring.running || settling) && tab === "yours";
  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !scoringHere;
  const sentinel = useInfiniteScroll(canLoadMore, loadMore, `${view}|${tab}`);

  const inTab = (m: Match) => !gone.has(m.jobId) && wordsMatch(m, query.trim()) && passesFilters(m, filters);
  const arrived = scoring.released.filter(inTab);
  let items = list.items;
  if (scoringHere && scoring.mode === "fresh") items = arrived;
  else if (scoringHere) {
    const known = new Set(list.items.map((item) => item.jobId));
    const score = (item: Job | Match) => (isMatch(item) ? item.matchScore : 0);
    items = [...list.items, ...arrived.filter((m) => !known.has(m.jobId))].sort((a, b) => score(b) - score(a));
  }
  // Which of the top jobs in Yours the user looks at, for retraining the match model (no change on screen).
  useSeenJobs({ token: ready ? token : null, watching: view === "jobs" && tab === "yours", jobIds: items.map((item) => item.jobId) });
  // Cards that came from the stream flash as they arrive; one the list already showed (a run picked up again) doesn't.
  const listed = useMemo(() => new Set(list.items.map((item) => item.jobId)), [list.items]);
  const arriving = useMemo(
    () => new Set(scoring.released.filter((m) => !listed.has(m.jobId)).map((m) => m.jobId)),
    [scoring.released, listed],
  );

  // --- the profile bars

  const setDraft = useCallback((patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);
  const dirty = ready && draftChanged(draft, original);
  const reviewBar = view === "profile" && reviewing && !!session && !dialog;
  const saveBar = view === "profile" && dirty && !dialog;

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
        onSignOut={() => void signOut()}
      />
      <main>
        <Hero view={view} climb={climbTarget(ready, hasProfile)} />
        <div id="view">
          <Suspense fallback={null}>
            {view === "jobs" && (
              <JobsPage
                ready={ready}
                name={name}
                search={search}
                filters={filters}
                onFilters={setFilters}
                kinds={kinds}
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
                error={!scoringHere ? list.error || null : null}
                retry={jobs.retry}
                sentinel={sentinel}
                onApply={clicked.apply}
                onMoveBack={(job) => void clicked.moveBack(job, list.clickedAt[job.jobId] ?? null)}
                goProfile={() => go("profile")}
                seeScore={() => {
                  go("profile");
                  nudgeUpload();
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
      <SiteFooter go={go} />
      {reviewBar && (
        <FloatingBar>
          <span>Looks right?</span>
          <button type="button" className="choose" onClick={() => void submitProfile("confirm")}>
            Find my matches
          </button>
        </FloatingBar>
      )}
      {!reviewBar && saveBar && (
        <FloatingBar>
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
        </FloatingBar>
      )}
      {toast && (
        <Toast
          toast={toast}
          onAction={() => {
            toast.action?.run();
            hideToast();
          }}
        />
      )}
      {dialog && (
        <Modal closing={dialogClosing} closable={dialog.kind !== "parsing"} focusKey={dialog.kind} onClose={() => closeDialog()}>
          {dialog.kind === "parsing" && <ParsingDialog state={dialog} employers={stats?.employers ?? null} />}
          {dialog.kind === "signin" && (
            <SignInDialog state={dialog} onProvider={(provider) => void signInWith(provider)} onClose={() => closeDialog()} />
          )}
        </Modal>
      )}
    </>
  );
}
