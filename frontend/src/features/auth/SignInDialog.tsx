import { CrossIcon, GoogleIcon, MicrosoftIcon } from "../../components/Icons";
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
  onClose: () => void;
}

const NAMES: Record<Provider, string> = { google: "Google", azure: "Microsoft" };
const PROVIDERS: { id: Provider; Icon: () => React.JSX.Element }[] = [
  { id: "google", Icon: GoogleIcon },
  { id: "azure", Icon: MicrosoftIcon },
];

// "Log in" from the header, or the first time a profile is saved: Google or Microsoft, nothing to type. Each button
// carries its provider's own mark, as their sign-in branding asks.
export function SignInDialog({ state, onProvider, onClose }: Props) {
  return (
    <>
      <div className="signin-head">
        <h2 id="m-h">{state.returning ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        {PROVIDERS.map(({ id, Icon }, i) => (
          <button
            key={id}
            type="button"
            className="ghost prov"
            aria-disabled={state.busy !== null || undefined}
            onClick={() => !state.busy && onProvider(id)}
            data-autofocus={i === 0 || undefined}
          >
            <Icon />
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
