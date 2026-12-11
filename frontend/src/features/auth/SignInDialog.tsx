import { CrossIcon, GoogleIcon, MicrosoftIcon } from "../../components/Icons";
import type { Provider } from "./signIn";

export interface SignInState {
  kind: "signin";
  busy: Provider | null; // on the way to this provider
  error: string;
  returning?: boolean; // opened from the header's Log in, not to save a profile
}

const NAMES: Record<Provider, string> = { google: "Google", azure: "Microsoft" };

// "Log in" from the header, or the first time a profile is saved: Google or Microsoft, nothing to type. Each button
// carries its provider's own mark, as their sign-in branding asks.
export function SignInDialog({
  state,
  onProvider,
  onClose,
}: {
  state: SignInState;
  onProvider: (provider: Provider) => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="signin-head">
        <h2 id="m-h">{state.returning ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        {(Object.keys(NAMES) as Provider[]).map((id, i) => (
          <button
            key={id}
            type="button"
            className="ghost prov"
            aria-disabled={state.busy !== null || undefined}
            onClick={() => !state.busy && onProvider(id)}
            data-autofocus={i === 0 || undefined}
          >
            {id === "google" ? <GoogleIcon /> : <MicrosoftIcon />}
            Continue with {NAMES[id]}
          </button>
        ))}
      </div>
      {state.busy && (
        <p role="status" className="muted small signin-note">
          Taking you to {NAMES[state.busy]}…
        </p>
      )}
      {state.error && !state.busy && (
        <p role="alert" className="err small signin-note">
          {state.error}
        </p>
      )}
    </>
  );
}
