import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";

function renderModal(closable: boolean) {
  const close = vi.fn();
  render(
    <Modal origin="50% 50%" closable={closable} focusKey="a" close={close}>
      <h2 id="m-h">Title</h2>
      <input aria-label="Field" data-autofocus />
    </Modal>,
  );
  return close;
}

describe("Modal", () => {
  it("focuses the marked field and closes on Escape", async () => {
    const close = renderModal(true);
    expect(screen.getByRole("dialog", { name: "Title" })).toBeInTheDocument();
    expect(screen.getByLabelText("Field")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
  });

  it("cannot be closed while it works", async () => {
    const close = renderModal(false);
    expect(document.querySelector(".lp-x")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
  });
});
