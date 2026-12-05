import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignInDialog, type SignInState } from "../SignInDialog";

const state = (patch: Partial<SignInState> = {}): SignInState => ({ kind: "signin", busy: null, error: "", ...patch });

function renderSignIn(signIn: SignInState) {
  const onProvider = vi.fn();
  render(<SignInDialog state={signIn} onProvider={onProvider} onClose={() => {}} />);
  return onProvider;
}

describe("SignInDialog", () => {
  it("offers Google and Microsoft, and nothing to type", async () => {
    const onProvider = renderSignIn(state());
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    await userEvent.click(screen.getByRole("button", { name: "Continue with Microsoft" }));
    expect(onProvider.mock.calls).toEqual([["google"], ["azure"]]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("is Log in when opened from the header", () => {
    renderSignIn(state({ returning: true }));
    expect(screen.getByRole("heading", { name: "Log in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("asks someone saving a profile to sign in to save it", () => {
    renderSignIn(state());
    expect(screen.getByRole("heading", { name: "Sign in to save your profile" })).toBeInTheDocument();
  });

  it("says where it's going and ignores more clicks while on its way", async () => {
    const onProvider = renderSignIn(state({ busy: "azure" }));
    expect(screen.getByRole("status")).toHaveTextContent("Taking you to Microsoft…");
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(onProvider).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toHaveAttribute("aria-disabled", "true");
  });

  it("shows what went wrong last time, with both buttons there to try again", () => {
    renderSignIn(state({ error: "Sign-in was cancelled. Choose Google or Microsoft to try again." }));
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(screen.getByRole("button", { name: "Continue with Google" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("button", { name: "Continue with Microsoft" })).not.toHaveAttribute("aria-disabled");
  });
});
