import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { MatchView } from "../../api/matches";
import { MatchTabs } from "./MatchTabs";

function Harness() {
  const [view, setView] = useState<MatchView>("open");
  return <MatchTabs view={view} counts={{ open: 12, applied: 3 }} onView={setView} />;
}

describe("MatchTabs", () => {
  it("labels both tabs with their counts and selects one at a time", async () => {
    render(<Harness />);
    const open = screen.getByRole("tab", { name: "Your matches (12)" });
    const applied = screen.getByRole("tab", { name: "Applied (3)" });
    expect(open).toHaveAttribute("aria-selected", "true");
    await userEvent.click(applied);
    expect(applied).toHaveAttribute("aria-selected", "true");
    expect(open).toHaveAttribute("aria-selected", "false");
  });

  it("moves between tabs with the arrow keys and keeps one tab stop", async () => {
    render(<Harness />);
    const open = screen.getByRole("tab", { name: /Your matches/ });
    const applied = screen.getByRole("tab", { name: /Applied/ });
    expect(applied).toHaveAttribute("tabindex", "-1");
    await userEvent.tab();
    expect(open).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(applied).toHaveFocus();
    expect(applied).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowRight}");
    expect(open).toHaveFocus();
  });

  it("leaves the counts off until they've loaded", () => {
    render(<MatchTabs view="open" counts={null} onView={() => {}} />);
    expect(screen.getByRole("tab", { name: "Your matches" })).toBeInTheDocument();
  });
});
