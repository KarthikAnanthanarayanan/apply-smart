import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ScoringBanner, type ScoringRun } from "./ScoringBanner";

const running: ScoringRun = { running: true, graded: 0, shortlist: 8, finished: null };

describe("ScoringBanner", () => {
  it("shows nothing when no run is going or just finished", () => {
    const { container } = render(<ScoringBanner run={{ ...running, running: false }} />);
    expect(container.innerHTML).toBe("");
  });

  it("counts the jobs scored out of the shortlist, with a bar that grows from where it was", () => {
    const { container } = render(<ScoringBanner run={{ ...running, graded: 2 }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Scoring your matches");
    expect(container.querySelector(".scan-num")?.textContent).toBe("2 of 8");
    expect(container.querySelector<HTMLElement>(".scan-bar i")?.style.getPropertyValue("--b")).toBe("0.250");
  });

  it("grows the bar from the share scored before", () => {
    const { container, rerender } = render(<ScoringBanner run={{ ...running, graded: 2 }} />);
    rerender(<ScoringBanner run={{ ...running, graded: 6 }} />);
    const bar = container.querySelector<HTMLElement>(".scan-bar i")!;
    expect(bar.style.getPropertyValue("--a")).toBe("0.250");
    expect(bar.style.getPropertyValue("--b")).toBe("0.750");
  });

  it("tells screen readers the count every five jobs, not every one", () => {
    const { rerender } = render(<ScoringBanner run={running} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Scoring your matches");
    rerender(<ScoringBanner run={{ ...running, graded: 4 }} />);
    expect(status.textContent).toBe("Scoring your matches");
    rerender(<ScoringBanner run={{ ...running, graded: 6 }} />);
    expect(status.textContent).toBe("6 of 8 jobs scored");
    rerender(<ScoringBanner run={{ ...running, graded: 7 }} />);
    expect(status.textContent).toBe("6 of 8 jobs scored");
  });

  it("turns green with the totals when the run finishes, in the same status region", () => {
    const { container, rerender } = render(<ScoringBanner run={{ ...running, graded: 8 }} />);
    const status = screen.getByRole("status");
    rerender(<ScoringBanner run={{ running: false, graded: 8, shortlist: 8, finished: 6 }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("done");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Your shortlist is ready, best match first");
    expect(container.querySelector(".scan-num")?.textContent).toBe("6 in Yours");
    expect(container.querySelector(".scan-bar")).toBeNull();
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Your shortlist is ready, best match first. 6 in Yours.");
  });

  it("says to widen the roles when nothing was shortlisted", () => {
    render(<ScoringBanner run={{ running: false, graded: 0, shortlist: 0, finished: 0 }} />);
    expect(screen.getByRole("status").textContent).toBe("Scoring finished. Widen the roles on your profile to see more matches.");
  });
});
