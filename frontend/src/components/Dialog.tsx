import { useEffect, useRef, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { RESUME_ACCEPT } from "../lib/format";
import { Cross, DialogSpark, GoogleMark, UploadIcon } from "./Icons";

export type Modal =
  | { kind: "choose"; reason: string; error: string }
  | { kind: "signin"; stage: "email" | "code"; email: string; code: string; busy: boolean; error: string; notice: string }
  | { kind: "working"; title: string; sub: string; steps: string[]; step: number };

interface Props {
  modal: Modal;
  origin: string;
  close: () => void;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onEmail: (email: string) => void;
  onCode: (code: string) => void;
  sendCode: () => void;
  verifyCode: () => void;
  useAnotherEmail: () => void;
  google: () => void;
  googleEnabled: boolean;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])';

export function Dialog(props: Props) {
  const { modal } = props;
  const dialog = useRef<HTMLDivElement>(null);
  const canClose = modal.kind !== "working";

  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    const target =
      root.querySelector<HTMLElement>("[data-autofocus]") ?? root.querySelector<HTMLElement>(".lp-x") ?? root.querySelector<HTMLElement>(FOCUSABLE) ?? root;
    target.focus();
  }, [modal.kind, modal.kind === "signin" ? modal.stage : null]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && canClose) {
      event.stopPropagation();
      props.close();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el.classList.contains("lp-file"));
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (modal.kind !== "signin" || modal.busy) return;
    if (modal.stage === "email") props.sendCode();
    else props.verifyCode();
  };

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <button type="button" className="lp-scrim" tabIndex={-1} aria-label="Close" onClick={() => canClose && props.close()} />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="m-h"
        className="lp-dialog"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={{ transformOrigin: props.origin }}
      >
        {canClose && (
          <button type="button" className="lp-x lp-x-light" aria-label="Close" onClick={props.close} style={{ position: "absolute", top: 12, right: 12 }}>
            <Cross />
          </button>
        )}
        {modal.kind === "choose" && (
          <>
            <span aria-hidden="true" style={{ width: 56, height: 56, borderRadius: "var(--r-lg)", background: "var(--tint)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <DialogSpark />
            </span>
            <h2 id="m-h" className="lp-mtitle">
              Add your resume
            </h2>
            <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>
              {modal.reason || "Every job gets a match score, the reasons it fits you, and what to check before applying."}
            </p>
            <div style={{ marginTop: 6 }}>
              <label className="lp-choose" style={{ minHeight: 52, padding: "0 26px", fontSize: 15, background: "var(--brand)" }}>
                <UploadIcon />
                Choose your resume
                <input type="file" accept={RESUME_ACCEPT} className="lp-file" data-autofocus onChange={props.onFile} />
              </label>
            </div>
            <span style={{ fontSize: 13, color: "var(--slate)" }}>PDF or Word, up to 10 MB</span>
            {modal.error && (
              <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
                {modal.error}
              </p>
            )}
          </>
        )}
        {modal.kind === "signin" && (
          <>
            <span aria-hidden="true" style={{ width: 56, height: 56, borderRadius: "var(--r-lg)", background: "var(--tint)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <DialogSpark />
            </span>
            <h2 id="m-h" className="lp-mtitle">
              {modal.stage === "email" ? "Sign in to save your profile" : "Check your email"}
            </h2>
            <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>
              {modal.stage === "email" ? "Your resume, profile and matches are kept under your account." : `Enter the 6-digit code we sent to ${modal.email}.`}
            </p>
            <form onSubmit={submit} style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
              {modal.stage === "email" ? (
                <>
                  {props.googleEnabled && (
                    <>
                      <button type="button" className="lp-ghost" onClick={props.google} style={{ gap: 10 }} disabled={modal.busy}>
                        <GoogleMark />
                        Continue with Google
                      </button>
                      <span aria-hidden="true" style={{ fontSize: 13, color: "var(--slate)" }}>
                        or
                      </span>
                    </>
                  )}
                  <label htmlFor="m-email" className="lp-sr">
                    Email address
                  </label>
                  <input
                    id="m-email"
                    className="lp-input"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    required
                    value={modal.email}
                    onChange={(e) => props.onEmail(e.target.value)}
                    data-autofocus
                  />
                  <button type="submit" className="lp-choose" disabled={modal.busy} style={{ minHeight: 48, padding: "0 22px", fontSize: 15, border: 0, background: "var(--brand)" }}>
                    {modal.busy ? "Sending…" : "Email me a code"}
                  </button>
                </>
              ) : (
                <>
                  <label htmlFor="m-code" className="lp-sr">
                    6-digit code
                  </label>
                  <input
                    id="m-code"
                    className="lp-input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="6-digit code"
                    maxLength={10}
                    required
                    value={modal.code}
                    onChange={(e) => props.onCode(e.target.value.replace(/\D/g, ""))}
                    data-autofocus
                    style={{ textAlign: "center", letterSpacing: "0.2em" }}
                  />
                  <button type="submit" className="lp-choose" disabled={modal.busy} style={{ minHeight: 48, padding: "0 22px", fontSize: 15, border: 0, background: "var(--brand)" }}>
                    {modal.busy ? "Checking…" : "Sign in"}
                  </button>
                  <button type="button" className="lp-textbtn" onClick={props.useAnotherEmail}>
                    Use another email
                  </button>
                </>
              )}
            </form>
            {modal.notice && !modal.error && (
              <p role="status" style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>
                {modal.notice}
              </p>
            )}
            {modal.error && (
              <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
                {modal.error}
              </p>
            )}
          </>
        )}
        {modal.kind === "working" && (
          <>
            <h2 id="m-h" className="lp-mtitle">
              {modal.title}
            </h2>
            <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)", overflowWrap: "anywhere" }}>{modal.sub}</p>
            <div
              className="lp-progress"
              role="progressbar"
              aria-label="Progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(((modal.step + 1) / modal.steps.length) * 100)}
            >
              <span style={{ transform: `scaleX(${((modal.step + 1) / modal.steps.length).toFixed(3)})` }} />
            </div>
            <ol role="status" aria-label="Steps" style={{ margin: "8px 0 0", padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10, alignSelf: "stretch", textAlign: "left" }}>
              {modal.steps.map((label, i) => {
                const done = modal.step > i;
                const current = modal.step === i;
                return (
                  <li key={label} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 15, color: done ? "var(--ink)" : current ? "var(--navy)" : "var(--slate)", transition: "color 240ms var(--ease)" }}>
                    <span
                      aria-hidden="true"
                      style={{
                        flex: "0 0 22px",
                        width: 22,
                        height: 22,
                        borderRadius: "var(--r-md)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: done ? "var(--brand)" : "var(--line)",
                        transition: "background 240ms var(--ease)",
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: "var(--surface)", opacity: done ? 1 : 0 }}>
                        <path d="M5 12l5 5L20 7" />
                      </svg>
                    </span>
                    {label}
                    <span className="lp-sr">{done ? ", done" : current ? ", in progress" : ""}</span>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </div>
  );
}
