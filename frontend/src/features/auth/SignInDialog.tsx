import { GoogleIcon, MicrosoftIcon } from "../../components/Icons";
import type { Provider } from "./signIn";

export interface SignInState {
  kind: "signin";
  busy: Provider | null; // on the way to this provider
  error: string;
  returning?: boolean; // opened from the header's Log in, not to save a profile
}

interface Props {
  state: SignInState;
  onProvider: (provider: Provider) => void;
}

const NAMES: Record<Provider, string> = { google: "Google", azure: "Microsoft" };

// Asks for an account the first time a profile is saved, or from the header's Log in. The two buttons follow
// Google's and Microsoft's sign-in branding: their own logos, colours and type, on our button shape.
export function SignInDialog({ state, onProvider }: Props) {
  const choose = (provider: Provider) => {
    if (!state.busy) onProvider(provider);
  };

  return (
    <>
      <h2 id="m-h">{state.returning ? "Sign in" : "Sign in to save your profile"}</h2>
      <p className="muted">
        {state.returning
          ? "Use the Google or Microsoft account with the email address you signed up with."
          : "Your resume, profile and matches are kept under your account."}
      </p>
      <div className="signin">
        <button
          type="button"
          className="ghost oauth google"
          aria-disabled={state.busy !== null || undefined}
          onClick={() => choose("google")}
          data-autofocus
        >
          <GoogleIcon />
          Continue with Google
        </button>
        <button
          type="button"
          className="ghost oauth microsoft"
          aria-disabled={state.busy !== null || undefined}
          onClick={() => choose("azure")}
        >
          <MicrosoftIcon />
          Continue with Microsoft
        </button>
      </div>
      {state.busy && (
        <p role="status" className="muted">
          Taking you to {NAMES[state.busy]}…
        </p>
      )}
      {state.error && !state.busy && (
        <p role="alert" className="err">
          {state.error}
        </p>
      )}
    </>
  );
}
