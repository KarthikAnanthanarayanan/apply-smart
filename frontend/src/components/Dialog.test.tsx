import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Dialog, type Modal } from "./Dialog";

function renderDialog(modal: Modal, overrides: Partial<Parameters<typeof Dialog>[0]> = {}) {
  const props = {
    modal,
    origin: "50% 50%",
    close: vi.fn(),
    onFile: vi.fn(),
    onEmail: vi.fn(),
    onCode: vi.fn(),
    sendCode: vi.fn(),
    verifyCode: vi.fn(),
    useAnotherEmail: vi.fn(),
    google: vi.fn(),
    googleEnabled: true,
    ...overrides,
  };
  render(<Dialog {...props} />);
  return props;
}

const signin = (patch: Partial<Extract<Modal, { kind: "signin" }>> = {}): Modal => ({ kind: "signin", stage: "email", email: "", code: "", busy: false, error: "", notice: "", ...patch });

describe("Dialog", () => {
  it("focuses the email field and sends a code on submit", async () => {
    const props = renderDialog(signin({ email: "a@b.co" }));
    expect(screen.getByLabelText("Email address")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(props.sendCode).toHaveBeenCalledOnce();
  });

  it("offers Google sign-in", async () => {
    const props = renderDialog(signin());
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(props.google).toHaveBeenCalledOnce();
  });

  it("leaves Google out when the project has it turned off", () => {
    renderDialog(signin(), { googleEnabled: false });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
  });

  it("asks for the code and keeps only digits", async () => {
    const props = renderDialog(signin({ stage: "code", email: "a@b.co" }));
    expect(screen.getByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText("Enter the 6-digit code we sent to a@b.co.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("6-digit code"), "1a");
    expect(props.onCode).toHaveBeenLastCalledWith("");
    expect(props.onCode).toHaveBeenCalledWith("1");
  });

  it("closes on Escape", async () => {
    const props = renderDialog(signin());
    await userEvent.keyboard("{Escape}");
    expect(props.close).toHaveBeenCalledOnce();
  });

  it("cannot be closed while it works, and reports progress", async () => {
    const props = renderDialog({ kind: "working", title: "Reading your resume", sub: "cv.pdf", steps: ["One", "Two"], step: 0 });
    expect(document.querySelector(".lp-x")).toBeNull();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    await userEvent.keyboard("{Escape}");
    expect(props.close).not.toHaveBeenCalled();
  });

  it("shows an upload error as an alert", () => {
    renderDialog({ kind: "choose", reason: "", error: "That file isn’t a PDF or Word document." });
    expect(screen.getByRole("alert")).toHaveTextContent("That file isn’t a PDF or Word document.");
  });
});
