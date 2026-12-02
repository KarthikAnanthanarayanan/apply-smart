import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { api, ApiError, chipParams, type Chip, type Job, type Match, type ResumeStatus, type SavedProfile, type Stats } from "./lib/api";
import { fileProblem, initialsOf, sameRoles, stillMotion, thousandsPlus } from "./lib/format";
import { googleSignInEnabled, supabase } from "./lib/supabase";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { JobCard, SearchBox, SkeletonCard } from "./components/JobCard";
import { Dialog, type Modal } from "./components/Dialog";
import { ProfileReady, ProfileVisitor, type Draft } from "./components/Profile";
import { Cross, UpArrow } from "./components/Icons";

type View = "feed" | "profile";

interface ListState {
  key: string;
  items: (Job | Match)[];
  nextCursor: string | null;
  total: number | null;
  loading: boolean;
  error: string;
}

const PAGE_SIZE = 20;
const RESUME_STEPS = ["Reading your resume", "Finding your experience and projects", "Pulling out your skills", "Working out roles that suit you"];
const AFTER_SIGN_IN = "applysmart:afterSignIn";
const BAR_CLOSED = "applysmart:barClosed";
const SEEN = "applysmart:seen";
const EXAMPLES = ["software roles that use React", "remote data internships", "registered nurse, part-time"];

const blankDraft: Draft = { roles: [], newRole: "", level: "entry", state: "", city: "" };

function storage(kind: "local" | "session") {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function read(kind: "local" | "session", key: string): string | null {
  try {
    return storage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(kind: "local" | "session", key: string, value: string | null) {
  try {
    if (value === null) storage(kind)?.removeItem(key);
    else storage(kind)?.setItem(key, value);
  } catch {
    return;
  }
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Something went wrong. Please try again.";
}

function originFrom(el: Element | null): string {
  try {
    if (!el) return "50% 50%";
    const r = el.getBoundingClientRect();
    const w = Math.min(460, window.innerWidth - 32);
    const ox = r.left + r.width / 2 - (window.innerWidth - w) / 2;
    const oy = r.top + r.height / 2 - (window.innerHeight - 420) / 2;
    return `${Math.round(ox)}px ${Math.round(oy)}px`;
  } catch {
    return "50% 50%";
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<View>("profile");
  const [saved, setSaved] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(blankDraft);
  const [formError, setFormError] = useState("");
  const [list, setList] = useState<ListState>({ key: "", items: [], nextCursor: null, total: null, loading: true, error: "" });
  const [query, setQuery] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiAsked, setAiAsked] = useState("");
  const [modal, setModal] = useState<Modal | null>(null);
  const [origin, setOrigin] = useState("50% 50%");
  const [toast, setToastText] = useState<string | null>(null);
  const [docked, setDocked] = useState(false);
  const [showTop, setShowTop] = useState(false);
  const [uploadVisible, setUploadVisible] = useState(true);
  const [barClosed, setBarClosed] = useState(() => read("session", BAR_CLOSED) === "1");
  const [dragOver, setDragOver] = useState(false);
  const [engineOpen, setEngineOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [live, setLive] = useState<{ done: boolean; count: number } | null>(null);
  const [arrivals, setArrivals] = useState<Set<string>>(() => new Set());
  const [stats, setStats] = useState<Stats | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [justRead, setJustRead] = useState(false);
  const [returning] = useState(() => read("local", SEEN) === "1");

  const heroRef = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const pendingFile = useRef<File | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const listSeq = useRef(0);
  const workSeq = useRef(0);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const ready = !!session && !!saved?.profile && !reviewing;
  const parsed = resume?.status === "ready" ? (resume.profile ?? null) : null;
  const hasProfile = !!session && (ready || reviewing);
  const name = (session?.user.user_metadata?.full_name as string | undefined) ?? (session?.user.user_metadata?.name as string | undefined) ?? "";

  const showToast = useCallback((text: string) => {
    clearTimeout(toastTimer.current);
    setToastText(text);
    toastTimer.current = setTimeout(() => setToastText(null), 4500);
  }, []);

  const setDraft = useCallback((patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);

  useEffect(() => {
    write("local", SEEN, "1");
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    api.stats().then(setStats, () => setStats(null));
    void googleSignInEnabled().then(setGoogleEnabled);
    return () => data.subscription.unsubscribe();
  }, []);

  const resetSignedOut = useCallback(() => {
    setSaved(null);
    setResume(null);
    setReviewing(false);
    setDraftState(blankDraft);
    setLive(null);
    setChips([]);
    setAiAsked("");
    setConfirmingDelete(false);
    setJustRead(false);
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      resetSignedOut();
      setLoaded(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [profile, latest] = await Promise.all([api.profile(token), api.resume(token)]);
        if (cancelled) return;
        setSaved(profile);
        setResume(latest);
        const fromResume = latest?.status === "ready" ? latest.profile : null;
        if (profile.profile) {
          setDraftState({ roles: profile.profile.wanted_roles, newRole: "", level: profile.profile.level, state: profile.profile.state, city: profile.profile.city ?? "" });
          setReviewing(false);
          setView("feed");
          if (profile.scoring) setLive({ done: false, count: profile.matches });
        } else if (fromResume) {
          setDraftState({ roles: fromResume.suggested_roles.slice(0, 5), newRole: "", level: fromResume.level, state: fromResume.state ?? "", city: fromResume.city ?? "" });
          setReviewing(true);
          setView("profile");
        } else {
          setView("profile");
        }
        if (read("session", AFTER_SIGN_IN) === "1") {
          write("session", AFTER_SIGN_IN, null);
          if (!profile.profile && !fromResume) setModal({ kind: "choose", reason: "You’re signed in. Choose your resume to carry on.", error: "" });
        }
      } catch (err) {
        if (!cancelled) showToast(errorText(err));
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, userId, token, resetSignedOut, showToast]);

  const listKey = `${ready ? "matches" : "jobs"}|${userId ?? ""}|${JSON.stringify(chips)}`;

  const loadPage = useCallback(
    async (key: string, cursor: string | null) => {
      const seq = ++listSeq.current;
      setList((l) => ({ ...(cursor ? l : { items: [], nextCursor: null, total: null }), key, loading: true, error: "" }));
      try {
        const params = chipParams(chips, { limit: String(PAGE_SIZE), cursor });
        const page =
          ready && token
            ? await api.matches(token, params).then((r) => ({ items: r.matches as (Job | Match)[], nextCursor: r.nextCursor, total: null }))
            : await api.jobs(params).then((r) => ({ items: r.jobs as (Job | Match)[], nextCursor: r.nextCursor, total: r.total }));
        if (seq !== listSeq.current) return;
        setList((l) => {
          const seen = new Set(cursor ? l.items.map((item) => item.jobId) : []);
          const items = [...(cursor ? l.items : []), ...page.items.filter((item) => !seen.has(item.jobId))];
          return { key, items, nextCursor: page.nextCursor, total: page.total ?? l.total, loading: false, error: "" };
        });
      } catch (err) {
        if (seq !== listSeq.current) return;
        setList((l) => ({ ...l, key, loading: false, error: errorText(err) }));
      }
    },
    [chips, ready, token],
  );

  useEffect(() => {
    if (!loaded) return;
    void loadPage(listKey, null);
  }, [loaded, listKey, loadPage]);

  useEffect(() => {
    if (!live || live.done || !token) return;
    let stopped = false;
    const tick = async () => {
      try {
        const [profile, page] = await Promise.all([api.profile(token), api.matches(token, chipParams(chips, { limit: String(Math.max(PAGE_SIZE, Math.min(100, list.items.length))) }))]);
        if (stopped) return;
        setSaved(profile);
        setList((l) => {
          const known = new Set(l.items.map((item) => item.jobId));
          const fresh = page.matches.filter((m) => !known.has(m.jobId)).map((m) => m.jobId);
          if (fresh.length) setArrivals((a) => new Set([...a, ...fresh]));
          return { ...l, items: page.matches, nextCursor: page.nextCursor, loading: false, error: "" };
        });
        setLive({ done: !profile.scoring, count: profile.matches });
      } catch {
        return;
      }
    };
    const timer = setInterval(tick, 3000);
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [live?.done, !!live, token, chips]);

  useEffect(() => {
    if (!live?.done) return;
    const timer = setTimeout(() => setLive(null), 900);
    return () => clearTimeout(timer);
  }, [live?.done]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && list.nextCursor && !list.loading && !list.error && !live) void loadPage(list.key, list.nextCursor);
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [list.nextCursor, list.loading, list.error, list.key, live, loadPage, view]);

  const placeClimber = useCallback(
    (y: number, h: number) => {
      const path = document.getElementById("lp-trail-path") as unknown as SVGPathElement | null;
      const g = document.getElementById("lp-climber");
      if (!path || !g || !path.getTotalLength) return;
      const base = hasProfile ? 0.5 : 0.22;
      const extra = stillMotion() ? 0 : Math.min(1, (y || 0) / Math.max(1, h || 400)) * 0.22;
      const L = path.getTotalLength();
      const at = Math.min(0.94, base + extra) * L;
      const p = path.getPointAtLength(at);
      const q = path.getPointAtLength(Math.min(L, at + 4));
      const dir = q.x >= p.x ? 1 : -1;
      g.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${1.7 * dir} 1.7)`);
    },
    [hasProfile],
  );

  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = 0;
      const y = window.scrollY || 0;
      const h = heroRef.current ? heroRef.current.offsetHeight : 400;
      setDocked(y > Math.max(120, h - 40));
      setShowTop(y > (window.innerHeight || 800) * 2);
      placeClimber(y, h);
      if (!stillMotion()) {
        const t = Math.min(1, y / Math.max(1, h));
        const rocket = document.getElementById("lp-rocket");
        if (rocket) rocket.style.transform = `translate(${(t * 22).toFixed(1)}px, ${(-t * 70).toFixed(1)}px)`;
        document.querySelectorAll<SVGElement>(".lp-px").forEach((el) => {
          const f = parseFloat(el.getAttribute("data-f") || "0");
          el.style.transform = `translateY(${(y * f).toFixed(1)}px)`;
        });
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    frame();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [placeClimber]);

  const uploadIo = useRef<IntersectionObserver | null>(null);
  const uploadRef = useCallback((el: HTMLDivElement | null) => {
    uploadIo.current?.disconnect();
    uploadIo.current = null;
    if (!el) {
      setUploadVisible(false);
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;
    uploadIo.current = new IntersectionObserver((entries) => setUploadVisible(entries.some((e) => e.isIntersecting)), { threshold: 0 });
    uploadIo.current.observe(el);
  }, []);

  useEffect(() => {
    try {
      window.scrollTo({ top: 0 });
    } catch {
      return;
    }
  }, [view]);

  useEffect(() => {
    if (confirmingDelete) cancelDeleteRef.current?.focus();
  }, [confirmingDelete]);

  const closeModal = useCallback(() => {
    workSeq.current++;
    setModal(null);
    pendingFile.current = null;
    const el = opener.current as HTMLElement | null;
    if (el?.focus) {
      try {
        el.focus({ preventScroll: true });
      } catch {
        return;
      }
    }
  }, []);

  const openModal = useCallback((next: Modal) => {
    setModal((current) => {
      if (!current) {
        opener.current = document.activeElement;
        setOrigin(originFrom(opener.current));
      }
      return next;
    });
  }, []);

  const goCreate = useCallback(() => {
    setView("profile");
    setConfirmingDelete(false);
    showToast("Add your resume to unlock your scores and reasons.");
  }, [showToast]);

  const startUpload = useCallback(
    async (file: File, accessToken: string) => {
      const seq = ++workSeq.current;
      openModal({ kind: "working", title: "Reading your resume", sub: file.name, steps: RESUME_STEPS, step: 0 });
      setDragOver(false);
      const ticker = setInterval(
        () => setModal((m) => (m?.kind === "working" && m.step < m.steps.length - 1 ? { ...m, step: m.step + 1 } : m)),
        stillMotion() ? 200 : 650,
      );
      try {
        await api.upload(accessToken, file);
        let status: ResumeStatus | null = null;
        for (let i = 0; i < 120; i++) {
          await wait(1500);
          if (seq !== workSeq.current) return;
          status = await api.resume(accessToken);
          if (status && status.status !== "parsing") break;
        }
        if (seq !== workSeq.current) return;
        if (!status || status.status === "parsing") throw new ApiError("Reading your resume is taking longer than it should. Please try again.", 0);
        if (status.status === "failed") {
          setModal({ kind: "choose", reason: "", error: status.parseError ?? "We couldn’t read that resume. Try another file." });
          return;
        }
        const profile = status.profile;
        setResume(status);
        setDraftState((d) => ({
          roles: (profile?.suggested_roles ?? d.roles).slice(0, 5),
          newRole: "",
          level: profile?.level ?? d.level,
          state: profile?.state ?? d.state,
          city: profile?.city ?? d.city,
        }));
        setReviewing(true);
        setJustRead(true);
        if (sessionRef.current) write("local", `applysmart:resumeName:${sessionRef.current.user.id}`, file.name);
        setModal(null);
        setView("profile");
        try {
          window.scrollTo({ top: 0 });
        } catch {
          return;
        }
      } catch (err) {
        if (seq === workSeq.current) setModal({ kind: "choose", reason: "", error: errorText(err) });
      } finally {
        clearInterval(ticker);
      }
    },
    [openModal],
  );

  const handleFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      setDragOver(false);
      const problem = fileProblem(file);
      if (problem) {
        openModal({ kind: "choose", reason: "", error: problem });
        return;
      }
      const current = sessionRef.current;
      if (!current) {
        pendingFile.current = file;
        openModal({ kind: "signin", stage: "email", email: "", code: "", busy: false, error: "", notice: "" });
        return;
      }
      void startUpload(file, current.access_token);
    },
    [openModal, startUpload],
  );

  const onFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      handleFile(file);
    },
    [handleFile],
  );

  const drop = {
    dragOver,
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      if (!dragOver) setDragOver(true);
    },
    onDragLeave: () => setDragOver(false),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDragOver(false);
      handleFile(event.dataTransfer?.files?.[0]);
    },
  };

  const sendCode = async () => {
    if (modal?.kind !== "signin") return;
    const email = modal.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setModal({ ...modal, error: "Enter your email address." });
      return;
    }
    setModal({ ...modal, busy: true, error: "", notice: "" });
    const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    setModal((m) => (m?.kind === "signin" ? (error ? { ...m, busy: false, error: error.message } : { ...m, busy: false, stage: "code", code: "", notice: "" }) : m));
  };

  const verifyCode = async () => {
    if (modal?.kind !== "signin") return;
    const code = modal.code.trim();
    if (!/^\d{6,10}$/.test(code)) {
      setModal({ ...modal, error: "Enter the code from the email." });
      return;
    }
    setModal({ ...modal, busy: true, error: "" });
    const { data, error } = await supabase.auth.verifyOtp({ email: modal.email.trim(), token: code, type: "email" });
    if (error || !data.session) {
      setModal((m) => (m?.kind === "signin" ? { ...m, busy: false, error: error?.message ?? "That code didn’t work. Try again." } : m));
      return;
    }
    setSession(data.session);
    const file = pendingFile.current;
    pendingFile.current = null;
    if (file) void startUpload(file, data.session.access_token);
    else setModal({ kind: "choose", reason: "You’re signed in. Choose your resume to carry on.", error: "" });
  };

  const google = async () => {
    if (modal?.kind !== "signin") return;
    setModal({ ...modal, busy: true, error: "" });
    write("session", AFTER_SIGN_IN, "1");
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin } });
    if (error) {
      write("session", AFTER_SIGN_IN, null);
      setModal((m) => (m?.kind === "signin" ? { ...m, busy: false, error: error.message } : m));
    }
  };

  const confirmedBody = () => {
    const pending = draft.newRole.trim();
    const wanted = pending && !draft.roles.some((r) => r.toLowerCase() === pending.toLowerCase()) && draft.roles.length < 5 ? [...draft.roles, pending] : draft.roles;
    return { wanted_roles: wanted, city: draft.city.trim() || null, state: draft.state, level: draft.level };
  };

  const submitProfile = async (kind: "confirm" | "save") => {
    if (!token) return;
    const body = confirmedBody();
    if (body.wanted_roles.length === 0) {
      setFormError("Add at least one role first");
      document.getElementById("pr-role")?.focus();
      return;
    }
    if (!body.state) {
      setFormError("Choose your state or territory first");
      document.getElementById("pr-state")?.focus();
      return;
    }
    try {
      await api.confirm(token, body);
      setDraftState({ roles: body.wanted_roles, newRole: "", level: body.level, state: body.state, city: body.city ?? "" });
      setSaved((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true }));
      setReviewing(false);
      setArrivals(new Set());
      setLive({ done: false, count: 0 });
      if (kind === "confirm") {
        setChips([]);
        setAiAsked("");
        setQuery("");
        setView("feed");
        try {
          window.scrollTo({ top: 0, behavior: stillMotion() ? "auto" : "smooth" });
        } catch {
          return;
        }
      } else {
        showToast("Saved. Your feed has been rescored.");
      }
    } catch (err) {
      showToast(errorText(err));
    }
  };

  const dirty =
    ready &&
    !!saved?.profile &&
    (!sameRoles(confirmedBody().wanted_roles, saved.profile.wanted_roles) ||
      draft.level !== saved.profile.level ||
      draft.state !== saved.profile.state ||
      (draft.city.trim() || null) !== (saved.profile.city ?? null));

  const discard = () => {
    if (!saved?.profile) return;
    const p = saved.profile;
    setDraftState({ roles: p.wanted_roles, newRole: "", level: p.level, state: p.state, city: p.city ?? "" });
    setFormError("");
  };

  const doDelete = async () => {
    if (!token) return;
    setDeleting(true);
    try {
      await api.deleteAccount(token);
      if (userId) write("local", `applysmart:resumeName:${userId}`, null);
      await supabase.auth.signOut();
      resetSignedOut();
      setSession(null);
      setView("profile");
      showToast("Your account and data were deleted.");
    } catch (err) {
      showToast(errorText(err));
    } finally {
      setDeleting(false);
    }
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    resetSignedOut();
    setSession(null);
    setView("feed");
  };

  const runSearch = async (text?: string) => {
    const t = (text ?? query).trim();
    if (!t) return;
    setAiAsked(t);
    setQuery("");
    setAiBusy(true);
    try {
      const result = await api.search(t);
      setChips(result.chips);
    } catch (err) {
      showToast(errorText(err));
    } finally {
      setAiBusy(false);
    }
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void runSearch();
    }
  };

  const clearFilters = () => {
    setQuery("");
    setChips([]);
    setAiAsked("");
  };

  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () => (q ? list.items.filter((item) => `${item.title} ${item.company ?? ""} ${item.location ?? ""}`.toLowerCase().includes(q)) : list.items),
    [list.items, q],
  );
  const currentList = list.key === listKey;
  const listLoading = list.loading || !currentList;
  const filtersActive = !!q || chips.length > 0;
  const totalJobs = stats?.jobs ?? null;
  const count = ready ? shown.length : q ? shown.length : (list.total ?? shown.length);
  const more = ready && !!list.nextCursor && !q;
  const countText = ready
    ? `${count}${more ? "+" : ""} ${count === 1 && !more ? "role" : "roles"} · best match first`
    : filtersActive
      ? `${count.toLocaleString("en-AU")} of ${(totalJobs ?? count).toLocaleString("en-AU")} roles shown`
      : `Showing the newest of ${(totalJobs ?? count).toLocaleString("en-AU")} roles`;
  const searching = aiBusy || (chips.length > 0 && listLoading && shown.length === 0);
  const aiReply =
    count === 0
      ? "I couldn’t find a role that fits all of that yet. Try loosening one part below."
      : `${count === 1 && !more ? "Here’s 1 role that fits." : `Here are ${count.toLocaleString("en-AU")}${more ? "+" : ""} roles that fit.`}${ready ? " Your best matches are first." : ""}`;
  const isEmpty = shown.length === 0 && !live && !listLoading && !list.error;

  const showBar = !ready && view === "feed" && !uploadVisible && !barClosed && !modal;
  const reviewBar = reviewing && !!session && view === "profile" && !modal;
  const showSave = dirty && view === "profile" && !modal;
  const initials = initialsOf(name, "Me");
  const resumeName = userId ? read("local", `applysmart:resumeName:${userId}`) : null;

  const toTop = () => {
    try {
      window.scrollTo({ top: 0, behavior: stillMotion() ? "auto" : "smooth" });
    } catch {
      window.scrollTo(0, 0);
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--surface)", fontFamily: "Inter, system-ui, sans-serif", color: "var(--ink)" }}>
      <Header
        solid={docked}
        docked={docked && view === "feed"}
        view={view}
        isReady={ready}
        initials={initials}
        query={query}
        onQuery={setQuery}
        onSearchKey={onSearchKey}
        goFeed={() => {
          setView("feed");
          setConfirmingDelete(false);
        }}
        goProfile={() => {
          setView("profile");
          setConfirmingDelete(false);
        }}
        goCreate={goCreate}
        engineOpen={engineOpen}
        toggleEngine={() => setEngineOpen((o) => !o)}
        jobsRead={stats ? thousandsPlus(stats.jobs) : "11,000+"}
        employers={stats ? thousandsPlus(stats.employers) : "1,000+"}
        standardTitles={stats ? stats.standardTitles.toLocaleString("en-AU") : "2,942"}
        scoredN={ready ? (saved?.matches ?? 0).toLocaleString("en-AU") : "—"}
        scoredLabel={ready ? "scored for you so far" : "scored once you add your resume"}
      />
      <div id="top" />
      <main>
      <Hero ref={heroRef} artMax={returning ? "min(460px, 58vh)" : "min(760px, 94vh)"} />

      {view === "feed" && (
        <>
          {!ready ? (
            <section aria-labelledby="up-h" style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 20px" }}>
              <div className="lp-card" ref={uploadRef} onDragOver={drop.onDragOver} onDragLeave={drop.onDragLeave} onDrop={drop.onDrop} style={{ borderColor: dragOver ? "var(--brand)" : "var(--line)" }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, textAlign: "center" }}>
                  <h1 id="up-h" className="lp-title">
                    Your next climb starts here.
                  </h1>
                  <p className="lp-lede">
                    Every night our AI reads{" "}
                    <strong style={{ color: "var(--navy)" }}>
                      {stats ? thousandsPlus(stats.jobs) : "11,000+"} jobs from {stats ? thousandsPlus(stats.employers) : "1,000+"} employers
                    </strong>{" "}
                    and ranks each one against{" "}
                    <span style={{ color: "var(--navy)", fontWeight: 700, textDecoration: "underline", textDecorationColor: "var(--line)", textDecorationThickness: "2.5px", textUnderlineOffset: 4 }}>your</span> profile.
                  </p>
                  <div style={{ marginTop: 4, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                    <button type="button" className="lp-choose" onClick={goCreate} style={{ minHeight: 52, padding: "0 26px", fontSize: 15, border: 0, background: "var(--brand)" }}>
                      Create my profile
                    </button>
                  </div>
                </div>
              </div>
            </section>
          ) : (
            <section aria-label="Search jobs or companies" style={{ position: "relative", zIndex: 2, maxWidth: 760, margin: "0 auto", padding: "0 20px" }}>
              <SearchBox id="lp-q2" hero query={query} onQuery={setQuery} onSearchKey={onSearchKey} runSearch={() => void runSearch()} />
            </section>
          )}
          <section aria-labelledby="jobs-h" style={{ maxWidth: 960, margin: "0 auto", padding: ready ? "28px 20px 120px" : "48px 20px 120px", display: "flex", flexDirection: "column", gap: 18 }}>
            {ready ? (
              <h1 id="jobs-h" className="lp-sr">
                Your matches
              </h1>
            ) : (
              <h2 id="jobs-h" className="lp-sr">
                Jobs
              </h2>
            )}
            {!ready && <SearchBox id="lp-q" hero={false} query={query} onQuery={setQuery} onSearchKey={onSearchKey} runSearch={() => void runSearch()} />}
            <p role="status" className="lp-sr">
              {listLoading ? "Loading jobs" : countText}
            </p>
            {searching && (
              <div className="lp-reply" role="status">
                <p className="lp-reply-you">“{aiAsked}”</p>
                <p className="lp-reply-me">
                  <span className="lp-aibusy-dot" aria-hidden="true" />
                  Looking through today’s roles…
                </p>
              </div>
            )}
            {!searching && chips.length > 0 && (
              <div className="lp-reply" role="status" aria-live="polite">
                <p className="lp-reply-you">“{aiAsked}”</p>
                <p className="lp-reply-me">{aiReply}</p>
                <div className="lp-aichips" role="group" aria-label="What I searched for">
                  <span className="lp-aichips-label">Searching for</span>
                  {chips.map((chip, i) => (
                    <button key={`${chip.param}-${chip.value}`} type="button" className="lp-aichip" onClick={() => setChips(chips.filter((_, k) => k !== i))} aria-label={`Remove ${chip.label} from your search`}>
                      {chip.label}
                      <Cross size={12} strokeWidth={2.6} />
                    </button>
                  ))}
                  <button type="button" className="lp-aiclear" onClick={clearFilters}>
                    Start over
                  </button>
                </div>
              </div>
            )}
            {!searching && aiAsked && chips.length === 0 && !aiBusy && shown.length > 0 && (
              <div className="lp-reply" role="status" aria-live="polite">
                <p className="lp-reply-you">“{aiAsked}”</p>
                <p className="lp-reply-me">I couldn’t turn that into a search. Try naming a role, a company or a place.</p>
              </div>
            )}
            {isEmpty && (filtersActive || !ready) && (
              <div style={{ background: "var(--surface)", border: "1.5px dashed var(--line)", borderRadius: "var(--r-lg)", padding: "36px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
                <h3 style={{ margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, color: "var(--ink)" }}>Nothing matches that search</h3>
                <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>Try describing it another way, or one of these:</p>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
                  {EXAMPLES.map((label) => (
                    <button key={label} type="button" className="lp-aichip lp-aiex" onClick={() => void runSearch(label)}>
                      {label}
                    </button>
                  ))}
                </div>
                <button type="button" className="lp-ghost" onClick={clearFilters}>
                  Clear search
                </button>
              </div>
            )}
            {isEmpty && ready && !filtersActive && (
              <div style={{ background: "var(--surface)", border: "1.5px dashed var(--line)", borderRadius: "var(--r-lg)", padding: "36px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
                <h3 style={{ margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, color: "var(--ink)" }}>No matches yet</h3>
                <p style={{ margin: 0, fontSize: 15, color: "var(--slate)", maxWidth: 460 }}>We read new jobs every night and score them against your profile. Adding another role can widen your matches.</p>
                <button type="button" className="lp-ghost" onClick={() => setView("profile")}>
                  Check my profile
                </button>
              </div>
            )}
            {list.error && currentList && (
              <div role="alert" style={{ background: "var(--surface)", border: "1.5px dashed var(--line)", borderRadius: "var(--r-lg)", padding: "36px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
                <h3 style={{ margin: 0, fontFamily: "Figtree, Inter, system-ui, sans-serif", fontWeight: 700, fontSize: 18, color: "var(--ink)" }}>We couldn’t load jobs</h3>
                <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>{list.error}</p>
                <button type="button" className="lp-ghost" onClick={() => void loadPage(listKey, list.items.length ? list.nextCursor : null)}>
                  Try again
                </button>
              </div>
            )}
            {live && (
              <div className="lp-live" role="status" aria-live="polite">
                <span className="lp-live-dot" aria-hidden="true" data-done={live.done ? "true" : "false"} />
                <span className="lp-live-title">{live.done ? `All ${live.count.toLocaleString("en-AU")} jobs scored` : "Scoring your matches"}</span>
                <span className="lp-live-count">{live.done ? "" : `${live.count.toLocaleString("en-AU")} scored`}</span>
                <span className="lp-live-bar" aria-hidden="true">
                  <span style={{ transform: `scaleX(${live.done ? 1 : Math.min(0.9, live.count / (live.count + 20)).toFixed(3)})` }} />
                </span>
              </div>
            )}
            {shown.map((item) => (
              <JobCard key={item.jobId} job={item} locked={!ready} arriving={arrivals.has(item.jobId)} onLocked={goCreate} />
            ))}
            {listLoading && !list.error && (
              <div role="status" aria-label="Loading jobs" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <SkeletonCard />
                <SkeletonCard />
                {shown.length === 0 && <SkeletonCard />}
              </div>
            )}
            <div ref={sentinel} aria-hidden="true" style={{ height: 1 }} />
          </section>
        </>
      )}

      {view === "profile" && !hasProfile && <ProfileVisitor onFile={onFile} drop={drop} />}

      {view === "profile" && hasProfile && (
        <ProfileReady
          draft={draft}
          setDraft={setDraft}
          resume={parsed}
          resumeName={resumeName}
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
          cancelDeleteRef={cancelDeleteRef}
        />
      )}
      </main>

      {showBar && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(16px + env(safe-area-inset-bottom, 0px))", zIndex: 45, display: "flex", justifyContent: "center", padding: "0 12px", pointerEvents: "none" }}>
          <div className="lp-bar" role="region" aria-label="Personal matches">
            <span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 15, fontWeight: 600 }}>Get your personal matches</span>
            <button type="button" className="lp-choose" onClick={goCreate} style={{ minHeight: 44, padding: "0 18px", fontSize: 15, border: 0, background: "var(--brand)" }}>
              Create my profile
            </button>
            <button
              type="button"
              className="lp-x"
              aria-label="Close"
              onClick={() => {
                setBarClosed(true);
                write("session", BAR_CLOSED, "1");
              }}
            >
              <Cross />
            </button>
          </div>
        </div>
      )}
      {reviewBar && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(16px + env(safe-area-inset-bottom, 0px))", zIndex: 45, display: "flex", justifyContent: "center", padding: "0 12px", pointerEvents: "none" }}>
          <div className="lp-bar" role="region" aria-label="Confirm your profile" style={{ maxWidth: 760 }}>
            <span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 15, fontWeight: 600 }}>Looks right?</span>
            <button type="button" className="lp-choose" onClick={() => void submitProfile("confirm")} style={{ minHeight: 44, padding: "0 20px", fontSize: 15, border: 0, background: "var(--brand)" }}>
              Find my matches
            </button>
          </div>
        </div>
      )}
      {showSave && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(16px + env(safe-area-inset-bottom, 0px))", zIndex: 45, display: "flex", justifyContent: "center", padding: "0 12px", pointerEvents: "none" }}>
          <div className="lp-bar" role="region" aria-label="Unsaved changes" style={{ maxWidth: 760 }}>
            <span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 15, fontWeight: 600 }}>You have unsaved changes</span>
            <button type="button" className="lp-barbtn" onClick={discard}>
              Discard
            </button>
            <button type="button" className="lp-choose" onClick={() => void submitProfile("save")} style={{ minHeight: 44, padding: "0 18px", fontSize: 15, border: 0, background: "var(--brand)" }}>
              Save and rescore
            </button>
          </div>
        </div>
      )}
      {toast && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(84px + env(safe-area-inset-bottom, 0px))", zIndex: 55, display: "flex", justifyContent: "center", padding: "0 16px", pointerEvents: "none" }}>
          <div className="lp-toast" role="status">
            {toast}
          </div>
        </div>
      )}
      <button
        type="button"
        className="lp-totop"
        aria-label="Back to top"
        aria-hidden={!showTop}
        tabIndex={showTop ? 0 : -1}
        onClick={toTop}
        style={{ opacity: showTop ? 1 : 0, transform: showTop ? "translateY(0)" : "translateY(8px)", pointerEvents: showTop ? "auto" : "none", bottom: showBar ? 92 : 24 }}
      >
        <UpArrow />
      </button>
      {modal && (
        <Dialog
          modal={modal}
          origin={origin}
          close={closeModal}
          onFile={onFile}
          onEmail={(email) => setModal((m) => (m?.kind === "signin" ? { ...m, email, error: "" } : m))}
          onCode={(code) => setModal((m) => (m?.kind === "signin" ? { ...m, code, error: "" } : m))}
          sendCode={() => void sendCode()}
          verifyCode={() => void verifyCode()}
          useAnotherEmail={() => setModal((m) => (m?.kind === "signin" ? { ...m, stage: "email", code: "", error: "" } : m))}
          google={() => void google()}
          googleEnabled={googleEnabled}
        />
      )}
    </div>
  );
}
