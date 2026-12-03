import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Header } from "./Header";

function TestHeader({ isReady, scored }: { isReady: boolean; scored: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <Header
      solid={false}
      docked={false}
      view="feed"
      isReady={isReady}
      initials="AB"
      query=""
      onQuery={vi.fn()}
      onSearchKey={vi.fn()}
      goFeed={vi.fn()}
      goProfile={vi.fn()}
      goCreate={vi.fn()}
      engineOpen={open}
      toggleEngine={() => setOpen((o) => !o)}
      jobsRead="11,000+"
      employers="1,000+"
      standardTitles="2,942"
      scored={scored}
    />
  );
}

describe("Header", () => {
  it("shows How it works as a quiet link whose panel starts collapsed", async () => {
    render(<TestHeader isReady={false} scored={null} />);
    const link = screen.getByRole("button", { name: "How it works" });
    expect(link).toHaveClass("lp-link");
    expect(link).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("lp-engine")).toHaveAttribute("aria-hidden", "true");
    await userEvent.click(link);
    expect(link).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("lp-engine")).toHaveAttribute("aria-hidden", "false");
  });

  it("offers a visitor one Add your resume action and no scored count", () => {
    render(<TestHeader isReady={false} scored={null} />);
    expect(screen.getByRole("button", { name: "Add your resume" })).toBeInTheDocument();
    expect(screen.queryByText("—")).toBeNull();
    expect(screen.queryByText(/scored/)).toBeNull();
    expect(screen.getByText("jobs read overnight")).toBeInTheDocument();
  });

  it("shows a signed-in user how many jobs were scored for them", () => {
    render(<TestHeader isReady scored="42" />);
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("scored for you so far")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add your resume" })).toBeNull();
  });
});
