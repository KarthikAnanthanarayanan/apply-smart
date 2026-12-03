import type { FormEvent } from "react";
import { BusyButton } from "../../components/BusyButton";
import { GoogleIcon } from "../../components/Icons";

export interface SignInState {
  kind: "signin";
  stage: "email" | "code";
  email: string;
  code: string;
  busy: boolean;
  error: string;
  notice: string;
  returning?: boolean; // opened from the header's Sign in, not to save a profile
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

// The prototype has no sign-in: this asks for an account the first time a profile is saved, in the prototype's style.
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
      <h2 id="m-h" style={{ margin: 0, font: "700 22px var(--display)" }}>
        {askingEmail ? (state.returning ? "Sign in" : "Sign in to save your profile") : "Check your email"}
      </h2>
      <p style={{ margin: 0, lineHeight: 1.55, color: "var(--slate)" }}>
        {askingEmail
          ? state.returning
            ? "Use the email you signed up with, and we’ll send you a code."
            : "Your resume, profile and matches are kept under your account."
          : `Enter the 6-digit code we sent to ${state.email}.`}
      </p>
      <form onSubmit={submit} className="signin">
        {askingEmail ? (
          <>
            {props.googleEnabled && (
              <>
                <button type="button" className="ghost" onClick={props.google} disabled={state.busy}>
                  <GoogleIcon />
                  Continue with Google
                </button>
                <span aria-hidden="true" className="or-word">
                  or
                </span>
              </>
            )}
            <label htmlFor="m-email" className="sr">
              Email address
            </label>
            <input
              id="m-email"
              className="input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
              value={state.email}
              onChange={(e) => props.onEmail(e.target.value)}
              data-autofocus
            />
            <BusyButton type="submit" className="choose" busy={state.busy}>
              Email me a code
            </BusyButton>
          </>
        ) : (
          <>
            <label htmlFor="m-code" className="sr">
              6-digit code
            </label>
            <input
              id="m-code"
              className="input"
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
            <BusyButton type="submit" className="choose" busy={state.busy}>
              Sign in
            </BusyButton>
            <button type="button" className="textbtn" onClick={props.useAnotherEmail}>
              Use another email
            </button>
          </>
        )}
      </form>
      {state.notice && !state.error && (
        <p role="status" style={{ margin: 0, color: "var(--slate)" }}>
          {state.notice}
        </p>
      )}
      {state.error && (
        <p role="alert" className="err">
          {state.error}
        </p>
      )}
    </>
  );
}
