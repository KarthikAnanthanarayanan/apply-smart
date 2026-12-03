import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Toast } from "./Toast";

describe("Toast", () => {
  it("offers its action as a button", async () => {
    const onAction = vi.fn();
    render(<Toast toast={{ text: "Moved to Applied", action: { label: "Undo", run: vi.fn() } }} onAction={onAction} />);
    expect(screen.getByRole("status")).toHaveTextContent("Moved to Applied · Undo");
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("shows plain text without one", () => {
    render(<Toast toast={{ text: "Saved", action: null }} onAction={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
