import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { deleteAccount } from "./api/account";
import { errorMessage } from "./api/client";
import { fetchStats, type Job, type Stats } from "./api/jobs";
import type { Match } from "./api/matches";
import { confirmProfile, fetchProfile, type SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { BusyButton } from "./components/BusyButton";
import { FloatingBar } from "./components/FloatingBar";
import { Header } from "./components/Header";
import { climbTarget, Hero } from "./components/Hero";
import { Modal } from "./components/Modal";
import { SiteFooter } from "./components/SiteFooter";
import { Toast } from "./components/Toast";
import { codeProblem, emailProblem, sendSignInCode, startGoogleSignIn, verifySignInCode } from "./features/auth/signIn";
import { SignInDialog, type SignInState } from "./features/auth/SignInDialog";
import { useSession } from "./features/auth/useSession";
import { isMatch } from "./features/jobs/JobCard";
import { forgetShownCards } from "./features/jobs/useCardMotion";
import { useClicked } from "./features/jobs/useClicked";
import { useInfiniteScroll } from "./features/jobs/useInfiniteScroll";
import { useJobList, type Tab } from "./features/jobs/useJobList";
import { useLiveScoring } from "./features/jobs/useLiveScoring";
import {
  blankDraft,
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
import { supabase } from "./lib/auth";
import { initialsOf } from "./lib/format";
import { stillMotion } from "./lib/motion";
import { useRoute, type View } from "./lib/router";
import { readStored, STORAGE_KEYS, writeStored } from "./lib/storage";
import { useToast } from "./lib/useToast";
import { clearVisitorClicks } from "./lib/visitorClicks";
import { AddProfilePage } from "./pages/AddProfilePage";
import { HowPage } from "./pages/HowPage";
import { JobsPage } from "./pages/JobsPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { ProfilePage } from "./pages/ProfilePage";

type Dialog = ParsingState | SignInState;
// What a visitor was doing when they were asked to sign in, carried on once they have.
type Pending = { kind: "file"; file: File } | { kind: "basics" } | null;

const LINK_FAILED = "That sign-in link didn’t work. Open it in the browser you asked for it from, or enter the code from the email.";
const UNREADABLE = "We couldn’t read that resume. Try another file.";
const SEARCH_DELAY_MS = 350;
const DIALOG_CLOSE_MS = 180;
const FINISHED_SHOWN_MS = 5200; // the banner's fade (app.css) takes 5s
const signInStart: SignInState = { kind: "signin", stage: "email", email: "", code: "", busy: false, error: "", notice: "" };

function pageTitle(view: View, hasProfile: boolean): string {
  const page = { jobs: "Jobs", how: "How it works", profile: hasProfile ? "Your profile" : "Add your profile", privacy: "Privacy Policy" }[
    view
  ];
  return `${page} · Apply Smart`;
}

function userName(session: Session | null): string {
  const meta = session?.user.user_metadata;
  return (meta?.full_name as string | undefined) ?? (meta?.name as string | undefined) ?? "";
}

function wordsMatch(match: Match, q: string): boolean {
  const text = `${match.title} ${match.company ?? ""}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

export default function App() {
  const { view, go } = useRoute();
  const { session, setSession, authReady, googleEnabled, linkFailed } = useSession();
  const { toast, showToast, hideToast } = useToast();
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(blankDraft);
  const [original, setOriginal] = useState<Draft>(blankDraft); // the saved profile, to tell what's changed
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState<"create" | "confirm" | "save" | "delete" | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [tab, setTab] = useState<Tab>("more");
  const [query, setQueryText] = useState("");
  const [q, setQ] = useState(""); // the keywords the lists are filtered by
  const [stats, setStats] = useState<Stats | null>(null);
  const [gone, setGone] = useState<Set<string>>(() => new Set()); // clicked while live scoring
  const [finished, setFinished] = useState<number | null>(null); // a scoring run just finished: the jobs in Yours

  const opener = useRef<Element | null>(null);
  const pending = useRef<Pending>(null);
  const uploadRun = useRef(0);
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

  const jobs = useJobList({ enabled: loaded, ready, token, userId, q, tab });
  const { reload } = jobs;
  const onScored = useCallback(
    (scored: number) => {
      setGone(new Set());
      reload();
      setFinished(scored);
    },
    [reload],
  );
  const scoring = useLiveScoring({ token, userId, onProfile: setSaved, onDone: onScored });

  useEffect(() => {
    if (finished === null) return;
    const timer = setTimeout(() => setFinished(null), FINISHED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [finished]);
  const clicked = useClicked({
    token: ready ? token : null,
    tab,
    list: jobs.list,
    setList: jobs.setList,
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
        if (readStored("local", STORAGE_KEYS.afterSignIn) === "1") {
          writeStored("local", STORAGE_KEYS.afterSignIn, null);
          if (!profile.profile) go("profile");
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
  }, [authReady, userId, token, resetSignedOut, resumeScoring, showToast, go]);

  useEffect(() => {
    if (linkFailed) showToast(LINK_FAILED);
  }, [linkFailed, showToast]);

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
          closeDialog(() => showToast(status.parseError ?? UNREADABLE));
          return;
        }
        const parsed = status.profile;
        const current = sessionRef.current;
        if (current) writeStored("local", STORAGE_KEYS.resumeName(current.user.id), file.name);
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

  const submitProfile = async (kind: "create" | "confirm" | "save", accessToken: string | null = token) => {
    const problem = draftProblem(draft);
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
    setBusy(kind);
    try {
      const body = profileFromDraft(draft);
      await confirmProfile(accessToken, body);
      const confirmed = draftFromProfile(body);
      setSaved((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true, shortlist: s?.shortlist ?? 0 }));
      setOriginal(confirmed);
      setDraftState(confirmed);
      setReviewing(false);
      setGone(new Set());
      setFinished(null);
      forgetShownCards();
      if (kind === "save") {
        reload();
        resumeScoring();
        showToast("Saved. Your jobs have been rescored.");
        return;
      }
      go("jobs", () => {
        setTab("yours");
        setQueryText("");
        setQ("");
      });
      startScoring();
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  // --- signing in, then carrying on with what the visitor was doing

  const signedIn = (next: Session) => {
    writeStored("local", STORAGE_KEYS.afterSignIn, null);
    const work = pending.current;
    pending.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, next.access_token);
      return;
    }
    closeDialog(() => {
      if (work?.kind === "basics") void submitProfile("create", next.access_token);
    });
  };

  // Signing in through the emailed link in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    signedIn(session);
    // signedIn isn't a dependency: it reads the pending work at the moment the session arrives.
  }, [session, dialog]);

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
    setSession(result.session);
    signedIn(result.session);
  };

  const google = async () => {
    if (dialog?.kind !== "signin") return;
    updateSignIn({ busy: true, error: "" });
    const error = await startGoogleSignIn();
    if (error) updateSignIn({ busy: false, error });
  };

  // --- account

  const signOutLocally = async () => {
    await supabase.auth.signOut();
    resetSignedOut();
    setSession(null);
  };

  const doDelete = async () => {
    if (!token) return;
    setBusy("delete");
    try {
      await deleteAccount(token);
      if (userId) writeStored("local", STORAGE_KEYS.resumeName(userId), null);
      clearVisitorClicks();
      forgetShownCards();
      await signOutLocally();
      window.scrollTo({ top: 0 });
      showToast("Your account and data were deleted.");
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    await signOutLocally();
    go("jobs");
  };

  // --- the job lists

  const { list, loadPage } = jobs;
  // Scored jobs arrive in Yours; More roles lists the jobs not graded, so it's reloaded once scoring's done.
  const scoringHere = scoring.running && tab === "yours";
  const loadMore = useCallback(() => void loadPage(list.key, list.nextCursor), [loadPage, list.key, list.nextCursor]);
  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !scoringHere;
  const sentinel = useInfiniteScroll(canLoadMore, loadMore, `${view}|${tab}`);

  const inTab = (m: Match) => !gone.has(m.jobId) && wordsMatch(m, q);
  const arrived = scoring.released.filter(inTab);
  let items = list.items;
  if (scoringHere && scoring.mode === "fresh") items = arrived;
  else if (scoringHere) {
    const known = new Set(list.items.map((item) => item.jobId));
    const score = (item: Job | Match) => (isMatch(item) ? item.matchScore : 0);
    items = [...list.items, ...arrived.filter((m) => !known.has(m.jobId))].sort((a, b) => score(b) - score(a));
  }
  const arriving = useMemo(() => new Set(scoring.released.map((m) => m.jobId)), [scoring.released]);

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
        hasProfile={hasProfile}
        initials={initialsOf(name, "")}
        signedIn={!!session}
        go={go}
        onSignIn={() => {
          pending.current = null;
          openDialog({ ...signInStart, returning: true });
        }}
      />
      <main>
        <Hero view={view} climb={climbTarget(ready, hasProfile)} />
        <div id="view">
          {view === "jobs" && (
            <JobsPage
              ready={ready}
              name={name}
              search={search}
              tab={tab}
              onTab={setTab}
              items={items}
              clickedAt={list.clickedAt}
              scoring={scoringHere}
              run={{ running: scoring.running, graded: saved?.matches ?? 0, shortlist: saved?.shortlist ?? 0, finished }}
              totalJobs={stats?.jobs ?? null}
              yours={list.counts?.yours ?? saved?.matches ?? 0}
              arriving={arriving}
              leaving={clicked.leaving}
              loading={!scoringHere && jobs.loading}
              error={jobs.current && !scoringHere ? list.error || null : null}
              retry={() => void loadPage(jobs.listKey, list.items.length ? list.nextCursor : null)}
              sentinel={sentinel}
              onApply={(job) => void clicked.apply(job)}
              onMoveBack={(job) => void clicked.moveBack(job)}
              goProfile={() => go("profile")}
              goHow={() => go("how")}
            />
          )}
          {view === "how" && <HowPage stats={stats} scored={ready ? (saved?.matches ?? 0) : null} />}
          {view === "profile" && !hasProfile && (
            <AddProfilePage
              draft={draft}
              setDraft={setDraft}
              error={formError}
              creating={busy === "create"}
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
              email={session?.user.email ?? ""}
              resumeName={userId && resume ? readStored("local", STORAGE_KEYS.resumeName(userId)) : null}
              barShown={reviewBar || saveBar}
              onFile={onFile}
              deleting={busy === "delete"}
              onDelete={() => void doDelete()}
              onSignOut={() => void signOut()}
            />
          )}
          {view === "privacy" && <PrivacyPage go={go} />}
        </div>
      </main>
      <SiteFooter go={go} />
      {reviewBar && (
        <FloatingBar>
          <span>Looks right?</span>
          <BusyButton className="choose" busy={busy === "confirm"} onClick={() => void submitProfile("confirm")}>
            Find my matches
          </BusyButton>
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
          <BusyButton className="choose" busy={busy === "save"} onClick={() => void submitProfile("save")}>
            Save and rescore
          </BusyButton>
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
        <Modal
          closing={dialogClosing}
          closable={dialog.kind !== "parsing"}
          focusKey={dialog.kind === "signin" ? `signin-${dialog.stage}` : dialog.kind}
          onClose={() => closeDialog()}
        >
          {dialog.kind === "parsing" && <ParsingDialog state={dialog} />}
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
    </>
  );
}
