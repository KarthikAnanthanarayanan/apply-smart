import type { FormEvent } from "react";
import { DialogBadge } from "../../components/DialogBadge";
import { GoogleMark } from "../../components/icons/GoogleMark";

export interface SignInState {
  kind: "signin";
  stage: "email" | "code";
  email: string;
  code: string;
  busy: boolean;
  error: string;
  notice: string;
}

interface Props {
  state: SignInState;
  googleEnabled: boolean;
  onEmail: (email: string) => void;
  onCode: (code: string) => void;
  sendCode: () => void;
  verifyCode: () => void;
  useAnotherEmail: () => void;
  google: () => void;
}

const primary = { minHeight: 48, padding: "0 22px", fontSize: 15, border: 0, background: "var(--brand)" } as const;

export function SignInDialog(props: Props) {
  const { state } = props;
  const askingEmail = state.stage === "email";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (state.busy) return;
    if (askingEmail) props.sendCode();
    else props.verifyCode();
  };

  return (
    <>
      <DialogBadge />
      <h2 id="m-h" className="lp-mtitle">
        {askingEmail ? "Sign in to save your profile" : "Check your email"}
      </h2>
      <p style={{ margin: 0, maxWidth: 380, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>
        {askingEmail
          ? "Your resume, profile and matches are kept under your account."
          : `Enter the 6-digit code we sent to ${state.email}.`}
      </p>
      <form onSubmit={submit} style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
        {askingEmail ? (
          <>
            {props.googleEnabled && (
              <>
                <button type="button" className="lp-ghost" onClick={props.google} style={{ gap: 10 }} disabled={state.busy}>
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
              value={state.email}
              onChange={(e) => props.onEmail(e.target.value)}
              data-autofocus
            />
            <button type="submit" className="lp-choose" disabled={state.busy} style={primary}>
              {state.busy ? "Sending…" : "Email me a code"}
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
              value={state.code}
              onChange={(e) => props.onCode(e.target.value.replace(/\D/g, ""))}
              data-autofocus
              style={{ textAlign: "center", letterSpacing: "0.2em" }}
            />
            <button type="submit" className="lp-choose" disabled={state.busy} style={primary}>
              {state.busy ? "Checking…" : "Sign in"}
            </button>
            <button type="button" className="lp-textbtn" onClick={props.useAnotherEmail}>
              Use another email
            </button>
          </>
        )}
      </form>
      {state.notice && !state.error && (
        <p role="status" style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>
          {state.notice}
        </p>
      )}
      {state.error && (
        <p role="alert" style={{ margin: 0, fontSize: 15, fontWeight: 500, color: "var(--navy)" }}>
          {state.error}
        </p>
      )}
    </>
  );
}
