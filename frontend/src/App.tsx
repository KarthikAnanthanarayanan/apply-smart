import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { deleteAccount } from "./api/account";
import { errorMessage } from "./api/client";
import { fetchStats, type Stats } from "./api/jobs";
import { confirmProfile, fetchProfile, type SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { BackToTop } from "./components/BackToTop";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Modal } from "./components/Modal";
import { SiteFooter } from "./components/SiteFooter";
import { Toast } from "./components/Toast";
import { useHeroScroll } from "./components/useHeroScroll";
import type { MatchView } from "./api/matches";
import { useApplied } from "./features/applied/useApplied";
import { codeProblem, emailProblem, sendSignInCode, startGoogleSignIn, verifySignInCode } from "./features/auth/signIn";
import { SignInDialog, type SignInState } from "./features/auth/SignInDialog";
import { useSession } from "./features/auth/useSession";
import { PersonalMatchesBar } from "./features/feed/PersonalMatchesBar";
import { useInfiniteScroll } from "./features/feed/useInfiniteScroll";
import { useJobList } from "./features/feed/useJobList";
import { useLiveScoring } from "./features/feed/useLiveScoring";
import { useRetryCountdown } from "./features/feed/useRetryCountdown";
import {
  blankDraft,
  draftChanged,
  draftFromProfile,
  draftFromResume,
  draftProblem,
  profileFromDraft,
  type Draft,
} from "./features/profile/draft";
import { ProfileVisitor } from "./features/profile/ProfileVisitor";
import { ReviewBar } from "./features/profile/ReviewBar";
import { UnsavedChangesBar } from "./features/profile/UnsavedChangesBar";
import { countText } from "./features/search/searchSummary";
import { useSearch } from "./features/search/useSearch";
import { ChooseResumeDialog, type ChooseState } from "./features/upload/ChooseResumeDialog";
import { READING_STEPS, uploadAndRead } from "./features/upload/readResume";
import { fileProblem } from "./features/upload/resumeFile";
import { useDropZone } from "./features/upload/useDropZone";
import { WorkingDialog, type WorkingState } from "./features/upload/WorkingDialog";
import { supabase } from "./lib/auth";
import { initialsOf, thousandsPlus } from "./lib/format";
import { scrollToTop, stillMotion } from "./lib/motion";
import { readStored, STORAGE_KEYS, writeStored } from "./lib/storage";
import { useToast } from "./lib/useToast";
import { useVisible } from "./lib/useVisible";
import { FeedPage } from "./pages/FeedPage";
import { ProfilePage } from "./pages/ProfilePage";

type View = "feed" | "profile";
type OpenDialog = ChooseState | SignInState | WorkingState;

const LINK_FAILED = "That sign-in link didn’t work. Open it in the browser you asked for it from, or enter the code from the email.";
const SIGNED_IN_REASON = "You’re signed in. Add your resume to carry on.";
const UNREADABLE = "We couldn’t read that resume. Try another file.";
const signInStart: SignInState = { kind: "signin", stage: "email", email: "", code: "", busy: false, error: "", notice: "" };

function dialogOrigin(el: Element | null): string {
  try {
    if (!el) return "50% 50%";
    const rect = el.getBoundingClientRect();
    const width = Math.min(460, window.innerWidth - 32);
    const x = rect.left + rect.width / 2 - (window.innerWidth - width) / 2;
    const y = rect.top + rect.height / 2 - (window.innerHeight - 420) / 2;
    return `${Math.round(x)}px ${Math.round(y)}px`;
  } catch {
    return "50% 50%";
  }
}

function userName(session: Session | null): string {
  const meta = session?.user.user_metadata;
  return (meta?.full_name as string | undefined) ?? (meta?.name as string | undefined) ?? "";
}

export default function App() {
  const { session, setSession, authReady, googleEnabled, linkFailed } = useSession();
  const { toast, showToast, hideToast } = useToast();
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<View>("profile");
  const [matchView, setMatchView] = useState<MatchView>("open");
  const [saved, setSaved] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(blankDraft);
  const [formError, setFormError] = useState("");
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [origin, setOrigin] = useState("50% 50%");
  const [barClosed, setBarClosed] = useState(() => readStored("session", STORAGE_KEYS.barClosed) === "1");
  const [engineOpen, setEngineOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [justRead, setJustRead] = useState(false);
  const [returning] = useState(() => readStored("local", STORAGE_KEYS.seen) === "1");

  const heroRef = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const pendingFile = useRef<File | null>(null);
  const uploadRun = useRef(0);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const ready = !!session && !!saved?.profile && !reviewing;
  const hasProfile = !!session && (ready || reviewing);
  const name = userName(session);

  const search = useSearch();
  const jobs = useJobList({ enabled: loaded, ready, token, userId, q: search.applied, view: matchView });
  const scoring = useLiveScoring({
    token,
    q: search.applied,
    showingOpen: matchView === "open",
    itemCount: jobs.list.items.length,
    setList: jobs.setList,
    onProfile: setSaved,
  });
  const applied = useApplied({ token, view: matchView, list: jobs.list, setList: jobs.setList, showToast });
  const { docked, showTop } = useHeroScroll(heroRef, hasProfile);
  const welcome = useVisible<HTMLDivElement>(true);

  const setDraft = useCallback((patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);

  useEffect(() => {
    writeStored("local", STORAGE_KEYS.seen, "1");
    fetchStats().then(setStats, () => setStats(null));
  }, []);

  const { clear: clearSearch } = search;
  const { start: startScoring, resume: resumeScoring, stop: stopScoring } = scoring;

  const resetSignedOut = useCallback(() => {
    setSaved(null);
    setResume(null);
    setReviewing(false);
    setDraftState(blankDraft);
    stopScoring();
    clearSearch();
    setConfirmingDelete(false);
    setJustRead(false);
    setMatchView("open");
  }, [stopScoring, clearSearch]);

  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      resetSignedOut();
      setLoaded(true);
      return;
    }
    let cancelled = false;
    const loadAccount = async () => {
      try {
        const [profile, latest] = await Promise.all([fetchProfile(token), fetchLatestResume(token)]);
        if (cancelled) return;
        setSaved(profile);
        setResume(latest);
        const fromResume = latest?.status === "ready" ? latest.profile : null;
        if (profile.profile) {
          setDraftState(draftFromProfile(profile.profile));
          setReviewing(false);
          setView("feed");
          if (profile.scoring) resumeScoring(profile.matches);
        } else if (fromResume) {
          setDraftState(draftFromResume(fromResume));
          setReviewing(true);
          setView("profile");
        } else {
          setView("profile");
        }
        if (readStored("local", STORAGE_KEYS.afterSignIn) === "1") {
          writeStored("local", STORAGE_KEYS.afterSignIn, null);
          if (!profile.profile && !fromResume) setDialog({ kind: "choose", reason: SIGNED_IN_REASON, error: "" });
        }
      } catch (err) {
        if (!cancelled) showToast(errorMessage(err));
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };
    void loadAccount();
    return () => {
      cancelled = true;
    };
  }, [authReady, userId, token, resetSignedOut, resumeScoring, showToast]);

  const { list, loadPage } = jobs;
  const loadMore = useCallback(() => void loadPage(list.key, list.nextCursor), [loadPage, list.key, list.nextCursor]);
  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !(scoring.live && matchView === "open");
  const retryList = useCallback(
    () => void loadPage(jobs.listKey, list.items.length ? list.nextCursor : null),
    [loadPage, jobs.listKey, list.items.length, list.nextCursor],
  );
  const retryIn = useRetryCountdown(jobs.current ? list.retryAt : null, retryList);
  const listError =
    retryIn === null ? list.error : `Too many requests right now. Trying again in ${retryIn} second${retryIn === 1 ? "" : "s"}.`;
  const sentinel = useInfiniteScroll(canLoadMore, loadMore, view);

  useEffect(() => scrollToTop(false), [view]);

  const closeDialog = useCallback(() => {
    uploadRun.current++;
    setDialog(null);
    pendingFile.current = null;
    const el = opener.current as HTMLElement | null;
    try {
      el?.focus?.({ preventScroll: true });
    } catch {
      return;
    }
  }, []);

  const openDialog = useCallback((next: OpenDialog) => {
    setDialog((current) => {
      if (!current) {
        opener.current = document.activeElement;
        setOrigin(dialogOrigin(opener.current));
      }
      return next;
    });
  }, []);

  const goCreate = useCallback(() => {
    setView("profile");
    setConfirmingDelete(false);
    showToast("Add your resume to unlock your scores and reasons.");
  }, [showToast]);

  const afterRead = useCallback((status: ResumeStatus, fileName: string) => {
    const parsed = status.profile;
    setResume(status);
    setDraftState((d) => (parsed ? draftFromResume(parsed, d) : { ...d, roles: d.roles.slice(0, 5), newRole: "" }));
    setReviewing(true);
    setJustRead(true);
    const current = sessionRef.current;
    if (current) writeStored("local", STORAGE_KEYS.resumeName(current.user.id), fileName);
    setDialog(null);
    setView("profile");
    scrollToTop(false);
  }, []);

  const startUpload = useCallback(
    async (file: File, accessToken: string) => {
      const run = ++uploadRun.current;
      const stillWanted = () => run === uploadRun.current;
      openDialog({ kind: "working", title: "Reading your resume", sub: file.name, steps: READING_STEPS, step: 0 });
      const advance = () => setDialog((d) => (d?.kind === "working" && d.step < d.steps.length - 1 ? { ...d, step: d.step + 1 } : d));
      const ticker = setInterval(advance, stillMotion() ? 200 : 650);
      try {
        const status = await uploadAndRead(accessToken, file, stillWanted);
        if (!status) return;
        if (status.status === "failed") {
          setDialog({ kind: "choose", reason: "", error: status.parseError ?? UNREADABLE });
          return;
        }
        afterRead(status, file.name);
      } catch (err) {
        if (stillWanted()) setDialog({ kind: "choose", reason: "", error: errorMessage(err) });
      } finally {
        clearInterval(ticker);
      }
    },
    [openDialog, afterRead],
  );

  const handleFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      const problem = fileProblem(file);
      if (problem) {
        openDialog({ kind: "choose", reason: "", error: problem });
        return;
      }
      const current = sessionRef.current;
      if (!current) {
        pendingFile.current = file;
        openDialog(signInStart);
        return;
      }
      void startUpload(file, current.access_token);
    },
    [openDialog, startUpload],
  );

  useEffect(() => {
    if (linkFailed) showToast(LINK_FAILED);
  }, [linkFailed, showToast]);

  // Signing in through the emailed link in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    writeStored("local", STORAGE_KEYS.afterSignIn, null);
    const file = pendingFile.current;
    pendingFile.current = null;
    if (file) void startUpload(file, session.access_token);
    else setDialog({ kind: "choose", reason: SIGNED_IN_REASON, error: "" });
  }, [session, dialog, startUpload]);

  const { zone: drop, endDrag } = useDropZone(handleFile);

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    endDrag();
    handleFile(file);
  };

  const updateSignIn = (patch: Partial<SignInState>) => setDialog((d) => (d?.kind === "signin" ? { ...d, ...patch } : d));

  const sendCode = async () => {
    if (dialog?.kind !== "signin") return;
    const email = dialog.email.trim();
    const problem = emailProblem(email);
    if (problem) {
      updateSignIn({ error: problem });
      return;
    }
    updateSignIn({ busy: true, error: "", notice: "" });
    const error = await sendSignInCode(email);
    updateSignIn(error ? { busy: false, error } : { busy: false, stage: "code", code: "", notice: "" });
  };

  const verifyCode = async () => {
    if (dialog?.kind !== "signin") return;
    const code = dialog.code.trim();
    const problem = codeProblem(code);
    if (problem) {
      updateSignIn({ error: problem });
      return;
    }
    updateSignIn({ busy: true, error: "" });
    const result = await verifySignInCode(dialog.email.trim(), code);
    if ("error" in result) {
      updateSignIn({ busy: false, error: result.error });
      return;
    }
    writeStored("local", STORAGE_KEYS.afterSignIn, null);
    setSession(result.session);
    const file = pendingFile.current;
    pendingFile.current = null;
    if (file) void startUpload(file, result.session.access_token);
    else setDialog({ kind: "choose", reason: SIGNED_IN_REASON, error: "" });
  };

  const google = async () => {
    if (dialog?.kind !== "signin") return;
    updateSignIn({ busy: true, error: "" });
    const error = await startGoogleSignIn();
    if (error) updateSignIn({ busy: false, error });
  };

  const submitProfile = async (kind: "confirm" | "save") => {
    if (!token) return;
    const body = profileFromDraft(draft);
    const problem = draftProblem(body);
    if (problem) {
      setFormError(problem.message);
      document.getElementById(problem.field)?.focus();
      return;
    }
    try {
      await confirmProfile(token, body);
      setDraftState(draftFromProfile(body));
      setSaved((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true }));
      setReviewing(false);
      startScoring();
      if (kind === "save") {
        showToast("Saved. Your feed has been rescored.");
        return;
      }
      clearSearch();
      setView("feed");
      scrollToTop(true);
    } catch (err) {
      showToast(errorMessage(err));
    }
  };

  const dirty = ready && !!saved?.profile && draftChanged(draft, saved.profile);

  const discard = () => {
    if (!saved?.profile) return;
    setDraftState(draftFromProfile(saved.profile));
    setFormError("");
  };

  const signOutLocally = async () => {
    await supabase.auth.signOut();
    resetSignedOut();
    setSession(null);
  };

  const doDelete = async () => {
    if (!token) return;
    setDeleting(true);
    try {
      await deleteAccount(token);
      if (userId) writeStored("local", STORAGE_KEYS.resumeName(userId), null);
      await signOutLocally();
      setView("profile");
      showToast("Your account and data were deleted.");
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const signOut = async () => {
    await signOutLocally();
    setView("feed");
  };

  const shown = list.items;
  const filtersActive = !!search.applied;
  const count = ready ? shown.length : (list.total ?? shown.length);
  const more = ready && !!list.nextCursor;

  const showWelcomeBar = !ready && view === "feed" && !welcome.visible && !barClosed && !dialog;
  const showReviewBar = reviewing && !!session && view === "profile" && !dialog;
  const showUnsavedBar = dirty && view === "profile" && !dialog;
  const jobsRead = stats ? thousandsPlus(stats.jobs) : "11,000+";
  const employers = stats ? thousandsPlus(stats.employers) : "1,000+";
  const goTo = (next: View) => {
    setView(next);
    setConfirmingDelete(false);
  };
  const closeWelcomeBar = () => {
    setBarClosed(true);
    writeStored("session", STORAGE_KEYS.barClosed, "1");
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--surface)", fontFamily: "Inter, system-ui, sans-serif", color: "var(--ink)" }}>
      <Header
        solid={docked}
        docked={docked && view === "feed"}
        view={view}
        isReady={ready}
        initials={initialsOf(name, "Me")}
        query={search.query}
        onQuery={search.setQuery}
        onSearchKey={search.onSearchKey}
        goFeed={() => goTo("feed")}
        goProfile={() => goTo("profile")}
        goCreate={goCreate}
        engineOpen={engineOpen}
        toggleEngine={() => setEngineOpen((open) => !open)}
        jobsRead={jobsRead}
        employers={employers}
        standardTitles={stats ? stats.standardTitles.toLocaleString("en-AU") : "2,942"}
        scored={ready ? (saved?.matches ?? 0).toLocaleString("en-AU") : null}
      />
      <div id="top" />
      <main>
        <Hero ref={heroRef} artMax={returning ? "min(460px, 58vh)" : "min(760px, 94vh)"} />
        {view === "feed" && (
          <FeedPage
            ready={ready}
            jobsRead={jobsRead}
            employers={employers}
            welcomeRef={welcome.ref}
            drop={drop}
            onCreate={goCreate}
            goProfile={() => setView("profile")}
            search={search}
            shown={shown}
            status={countText({ count, more, ready, applied: matchView === "applied", filtersActive, totalJobs: stats?.jobs ?? null })}
            filtersActive={filtersActive}
            loading={jobs.loading}
            error={jobs.current ? listError || null : null}
            retry={retryList}
            retryWaiting={retryIn !== null}
            live={scoring.live}
            arrivals={scoring.arrivals}
            sentinel={sentinel}
            matchView={matchView}
            counts={list.counts}
            onMatchView={setMatchView}
            leaving={applied.leaving}
            onApply={applied.markApplied}
            onMoveBack={applied.moveBack}
          />
        )}
        {view === "profile" && !hasProfile && <ProfileVisitor onFile={onFile} drop={drop} />}
        {view === "profile" && hasProfile && (
          <ProfilePage
            draft={draft}
            setDraft={setDraft}
            resume={resume?.status === "ready" ? (resume.profile ?? null) : null}
            resumeName={userId ? readStored("local", STORAGE_KEYS.resumeName(userId)) : null}
            justRead={justRead}
            displayName={name || "Your profile"}
            initials={initialsOf(name, "You")}
            email={session?.user.email ?? ""}
            reviewing={reviewing}
            dirty={dirty}
            formError={formError}
            onFile={onFile}
            discard={discard}
            save={() => void submitProfile("save")}
            confirmingDelete={confirmingDelete}
            askDelete={() => setConfirmingDelete(true)}
            cancelDelete={() => setConfirmingDelete(false)}
            doDelete={() => void doDelete()}
            deleting={deleting}
            signOut={() => void signOut()}
          />
        )}
      </main>
      <SiteFooter />
      {showWelcomeBar && <PersonalMatchesBar onCreate={goCreate} onClose={closeWelcomeBar} />}
      {showReviewBar && <ReviewBar confirm={() => void submitProfile("confirm")} />}
      {showUnsavedBar && <UnsavedChangesBar discard={discard} save={() => void submitProfile("save")} />}
      {toast && (
        <Toast
          toast={toast}
          onAction={() => {
            toast.action?.run();
            hideToast();
          }}
        />
      )}
      <BackToTop shown={showTop} raised={showWelcomeBar} />
      {dialog && (
        <Modal
          origin={origin}
          closable={dialog.kind !== "working"}
          focusKey={dialog.kind === "signin" ? `signin-${dialog.stage}` : dialog.kind}
          close={closeDialog}
        >
          {dialog.kind === "choose" && <ChooseResumeDialog state={dialog} onFile={onFile} />}
          {dialog.kind === "working" && <WorkingDialog state={dialog} />}
          {dialog.kind === "signin" && (
            <SignInDialog
              state={dialog}
              googleEnabled={googleEnabled}
              onEmail={(email) => updateSignIn({ email, error: "" })}
              onCode={(code) => updateSignIn({ code, error: "" })}
              sendCode={() => void sendCode()}
              verifyCode={() => void verifyCode()}
              useAnotherEmail={() => updateSignIn({ stage: "email", code: "", error: "" })}
              google={() => void google()}
            />
          )}
        </Modal>
      )}
    </div>
  );
}
