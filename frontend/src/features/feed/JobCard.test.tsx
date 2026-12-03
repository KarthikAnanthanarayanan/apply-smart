import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { JobCard } from "./JobCard";

const job: Job = {
  jobId: "j1",
  title: "Electrician",
  company: "Stowe",
  city: "Brisbane",
  state: "Queensland",
  remote: false,
  location: "Brisbane, Queensland",
  applyUrl: "https://example.com/apply",
  lastUpdated: "2026-12-01T00:00:00Z",
};

describe("JobCard", () => {
  it("locks the score for a visitor and sends them to create a profile", async () => {
    const onLocked = vi.fn();
    render(<JobCard job={job} locked arriving={false} onLocked={onLocked} />);
    await userEvent.click(screen.getByRole("button", { name: "See why you’d fit" }));
    await userEvent.click(screen.getByRole("button", { name: /See your match score for Electrician/ }));
    expect(onLocked).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("img", { name: /Match score/ })).toBeNull();
  });

  it("shows the score, reasons and checks for a match", () => {
    const match: Match = {
      ...job,
      matchScore: 82,
      reasons: ["Licensed in Queensland."],
      checks: ["Ask about the night roster."],
      scoredAt: "2026-12-01T00:00:00Z",
      appliedAt: null,
    };
    render(<JobCard job={match} locked={false} arriving onLocked={vi.fn()} />);
    expect(screen.getByRole("img", { name: "Match score 82 out of 100" })).toBeInTheDocument();
    expect(screen.getByText("Licensed in Queensland.")).toBeInTheDocument();
    expect(screen.getByText("Ask about the night roster.")).toBeInTheDocument();
    expect(screen.getByRole("article")).toHaveClass("lp-arrive");
  });

  it("opens the employer's ad in a new tab and says so", () => {
    render(<JobCard job={job} locked arriving={false} onLocked={vi.fn()} />);
    const link = screen.getByRole("link", { name: /^Apply\s+to Electrician at Stowe \(opens the employer’s site\)/ });
    expect(link).toHaveAttribute("href", "https://example.com/apply");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("marks a match applied as its Apply link opens the employer's page", async () => {
    const onApply = vi.fn();
    const match: Match = { ...job, matchScore: 70, reasons: [], checks: [], scoredAt: "2026-12-01T00:00:00Z", appliedAt: null };
    render(<JobCard job={match} locked={false} arriving={false} onLocked={vi.fn()} onApply={onApply} />);
    const link = screen.getByRole("link", { name: /^Apply/ });
    link.addEventListener("click", (e) => e.preventDefault());
    await userEvent.click(link);
    expect(onApply).toHaveBeenCalledWith(match);
  });

  it("shows when an applied role was applied to, keeps its notes, and can move it back", async () => {
    const onMoveBack = vi.fn();
    const match: Match = {
      ...job,
      matchScore: 76,
      reasons: ["Licensed in Queensland."],
      checks: [],
      scoredAt: "2026-12-01T00:00:00Z",
      appliedAt: "2026-12-04T01:00:00Z",
    };
    render(<JobCard job={match} locked={false} arriving={false} onLocked={vi.fn()} onMoveBack={onMoveBack} />);
    expect(screen.getByText("Applied on 4 Dec")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Match score 76 out of 100" })).toBeInTheDocument();
    expect(screen.getByText("Licensed in Queensland.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Not applied? Move back Electrician to your matches" }));
    expect(onMoveBack).toHaveBeenCalledWith(match);
  });
});
