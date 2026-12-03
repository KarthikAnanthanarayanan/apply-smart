import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignInDialog, type SignInState } from "./SignInDialog";

const state = (patch: Partial<SignInState> = {}): SignInState => ({
  kind: "signin",
  stage: "email",
  email: "",
  code: "",
  busy: false,
  error: "",
  notice: "",
  ...patch,
});

function renderSignIn(signIn: SignInState, googleEnabled = true) {
  const props = { onEmail: vi.fn(), onCode: vi.fn(), sendCode: vi.fn(), verifyCode: vi.fn(), useAnotherEmail: vi.fn(), google: vi.fn() };
  render(<SignInDialog state={signIn} googleEnabled={googleEnabled} {...props} />);
  return props;
}

describe("SignInDialog", () => {
  it("sends a code when the email form is submitted", async () => {
    const props = renderSignIn(state({ email: "a@b.co" }));
    await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(props.sendCode).toHaveBeenCalledOnce();
  });

  it("offers Google only when the project has it turned on", async () => {
    const props = renderSignIn(state());
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(props.google).toHaveBeenCalledOnce();
  });

  it("asks a returning user who opened it from the header to sign in", () => {
    renderSignIn(state({ returning: true }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText("Use the email you signed up with, and we’ll send you a code.")).toBeTruthy();
  });

  it("asks someone saving a profile to sign in to save it", () => {
    renderSignIn(state());
    expect(screen.getByRole("heading", { name: "Sign in to save your profile" })).toBeTruthy();
  });

  it("leaves Google out when it is turned off", () => {
    renderSignIn(state(), false);
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
  });

  it("asks for the code and keeps only digits", async () => {
    const props = renderSignIn(state({ stage: "code", email: "a@b.co" }));
    expect(screen.getByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText("Enter the 6-digit code we sent to a@b.co.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("6-digit code"), "1a");
    expect(props.onCode).toHaveBeenLastCalledWith("");
    expect(props.onCode).toHaveBeenCalledWith("1");
  });

  it("does not submit twice while busy", async () => {
    const props = renderSignIn(state({ stage: "code", code: "123456", busy: true }));
    await userEvent.type(screen.getByLabelText("6-digit code"), "{Enter}");
    expect(props.verifyCode).not.toHaveBeenCalled();
  });
});
