import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Job } from "../../../api/jobs";
import type { Match } from "../../../api/matches";
import { JobCard } from "../JobCard";

const JOB: Job = {
  jobId: "j1",
  title: "Data Analyst",
  company: "Acme",
  city: "Sydney",
  state: "NSW",
  location: "Sydney NSW",
  pay: "$78k–$85k",
  logoUrl: null,
  applyUrl: "https://example.com/apply",
  workMode: "hybrid",
  employmentType: "contract",
  postedAt: new Date().toISOString(),
  isFresh: false,
  listing: false,
};

const MATCH: Match = { ...JOB, matchScore: 82, appliedAt: null };

function renderCard(locked: boolean, job: Job | Match = JOB, appliedOn: string | null = null) {
  return render(
    <JobCard
      job={job}
      appliedOn={appliedOn}
      arriving={false}
      leaving={false}
      onApply={vi.fn()}
      onMoveBack={vi.fn()}
      onAddProfile={vi.fn()}
      locked={locked}
    />,
  );
}

describe("JobCard's facts", () => {
  it("shows the pay, type and mode, the company's initial without a logo, and the places", () => {
    const { container } = renderCard(false);
    expect(container.querySelector(".pay-t")!.textContent).toBe("Pay: $78k–$85k");
    expect([...container.querySelectorAll(".mc")].map((tag) => [tag.getAttribute("data-c"), tag.textContent])).toEqual([
      ["blue", "Fixed-term"],
      ["teal", "Hybrid"],
      ["slate", "Posted Today"],
    ]);
    expect(container.querySelector(".logo-none")!.textContent).toBe("A");
    expect(screen.getByText("Sydney NSW")).toBeTruthy();
  });

  it("loads a logo lazily into a fixed 96px box", () => {
    const { container } = renderCard(false, { ...JOB, logoUrl: "https://cdn.example.com/acme.webp" });
    const img = container.querySelector(".logo img")!;
    expect(img.getAttribute("loading")).toBe("lazy");
    expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual(["96", "96"]);
  });

  it("says when it was posted: whole days up to 20, then weeks, then 2+ months", () => {
    const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000 - 60_000).toISOString();
    const posted = (postedAt: string) =>
      renderCard(false, { ...JOB, jobId: postedAt, postedAt }).container.querySelector('.mc[data-c="slate"]')?.textContent ?? null;
    expect(posted(ago(0))).toBe("Posted Today");
    expect(posted(ago(1))).toBe("Posted 1 day ago");
    expect(posted(ago(20))).toBe("Posted 20 days ago");
    expect(posted(ago(21))).toBe("Posted 3 weeks ago");
    expect(posted(ago(56))).toBe("Posted 8 weeks ago");
    expect(posted(ago(57))).toBe("Posted 2+ months ago");
    expect(posted(new Date(Date.now() + 5 * 60_000).toISOString())).toBe("Posted Today"); // a moment ahead of the clock
    expect(posted("not a date")).toBeNull();
  });

  it("leaves out what it doesn't know", () => {
    const { container } = renderCard(false, { ...JOB, pay: null, workMode: null, employmentType: null, company: null });
    expect(container.querySelector(".pay-t")).toBeNull();
    expect([...container.querySelectorAll(".mc")].map((tag) => tag.getAttribute("data-c"))).toEqual(["slate"]);
    expect(container.querySelector(".logo")).toBeNull();
  });
});

describe("JobCard's score", () => {
  it("gives a visitor See score, which opens Add your profile", () => {
    renderCard(true);
    expect(screen.getByRole("button", { name: "See score for Data Analyst. Add your profile to see it." })).toBeTruthy();
  });

  it("shows a signed-in user's More roles job with no score at all", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: /See score/ })).toBeNull();
    expect(screen.queryByRole("img", { name: /Match score/ })).toBeNull();
  });

  it("rings a match's score", () => {
    renderCard(false, MATCH);
    expect(screen.getByRole("img", { name: "Match score 82 out of 100" })).toBeTruthy();
  });
});

describe("JobCard's Apply", () => {
  it("says where Apply goes: the employer's site, or a role's listing", () => {
    renderCard(false);
    expect(screen.getByRole("link", { name: /^Apply\s*to Data Analyst at Acme \(opens the employer’s site in a new tab\)$/ })).toBeTruthy();
    renderCard(false, { ...JOB, jobId: "j2", listing: true });
    expect(screen.getByRole("link", { name: /\(opens the job listing in a new tab\)$/ })).toBeTruthy();
  });

  it("on Applied, says when, opens the job again and offers Move back", () => {
    renderCard(false, MATCH, "4 Dec");
    expect(screen.getByRole("link", { name: /^Open again:\s*Data Analyst at Acme/ })).toBeTruthy();
    expect(screen.getAllByText("Applied 4 Dec")).toHaveLength(2); // beside the title, and beside Apply on phones
    expect(screen.getByRole("button", { name: /^Move back\s*Data Analyst to your jobs$/ })).toBeTruthy();
  });
});
