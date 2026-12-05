import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { percentScored, ScoringBanner, type ScoringRun } from "../ScoringBanner";

const running: ScoringRun = { running: true, scored: 0, total: 800, found: 0, finished: null };

describe("ScoringBanner", () => {
  it("shows nothing when no run is going or just finished", () => {
    const { container } = render(<ScoringBanner run={{ ...running, running: false }} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the share scored and the count, with a bar that grows from where it was", () => {
    const { container } = render(<ScoringBanner run={{ ...running, scored: 200, found: 12 }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Scoring your matches");
    expect(container.querySelector(".scan-num")?.textContent).toBe("25% · 200 of 800");
    expect(container.querySelector(".scan-num b")?.textContent).toBe("25%");
    expect(container.querySelector<HTMLElement>(".scan-bar i")?.style.getPropertyValue("--b")).toBe("0.250");
  });

  it("has no count until the run's size is known", () => {
    const { container } = render(<ScoringBanner run={{ ...running, total: 0 }} />);
    expect(container.querySelector(".scan-num")).toBeNull();
    expect(container.querySelector<HTMLElement>(".scan-bar i")?.style.getPropertyValue("--b")).toBe("0.000");
  });

  it("grows the bar from the share scored before", () => {
    const { container, rerender } = render(<ScoringBanner run={{ ...running, scored: 200 }} />);
    rerender(<ScoringBanner run={{ ...running, scored: 600 }} />);
    const bar = container.querySelector<HTMLElement>(".scan-bar i")!;
    expect(bar.style.getPropertyValue("--a")).toBe("0.250");
    expect(bar.style.getPropertyValue("--b")).toBe("0.750");
  });

  it("tells screen readers the count every 10%, not on every event", () => {
    const { rerender } = render(<ScoringBanner run={running} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Scoring your matches");
    rerender(<ScoringBanner run={{ ...running, scored: 60 }} />);
    expect(status.textContent).toBe("Scoring your matches");
    rerender(<ScoringBanner run={{ ...running, scored: 90 }} />);
    expect(status.textContent).toBe("90 of 800 jobs scored");
    rerender(<ScoringBanner run={{ ...running, scored: 120 }} />);
    expect(status.textContent).toBe("90 of 800 jobs scored");
    rerender(<ScoringBanner run={{ ...running, scored: 1600, total: 2000 }} />);
    expect(status.textContent).toBe("1,600 of 2,000 jobs scored");
  });

  it("turns green with the totals when the run finishes, in the same status region", () => {
    const { container, rerender } = render(<ScoringBanner run={{ ...running, scored: 800, found: 6 }} />);
    const status = screen.getByRole("status");
    rerender(<ScoringBanner run={{ running: false, scored: 800, total: 800, found: 6, finished: 6 }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("done");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Your shortlist is ready, best match first");
    expect(container.querySelector(".scan-num")?.textContent).toBe("6 in Yours");
    expect(container.querySelector(".scan-bar")).toBeNull();
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Your shortlist is ready, best match first. 6 in Yours.");
  });

  it("says to widen the roles when nothing made Yours", () => {
    render(<ScoringBanner run={{ running: false, scored: 0, total: 0, found: 0, finished: 0 }} />);
    expect(screen.getByRole("status").textContent).toBe("Scoring finished. Widen the roles on your profile to see more matches.");
  });

  it("rounds the share as the contract says, never past 100", () => {
    expect(percentScored(1, 3)).toBe(33);
    expect(percentScored(2, 3)).toBe(67);
    expect(percentScored(5, 4)).toBe(100);
    expect(percentScored(3, 0)).toBe(0);
  });
});
