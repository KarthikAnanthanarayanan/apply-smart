import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { JobCard } from "./JobCard";

const JOB: Job = {
  jobId: "j1",
  title: "Data Analyst",
  company: "Acme",
  city: "Sydney",
  state: "New South Wales",
  location: "Sydney, New South Wales",
  applyUrl: "https://example.com/apply",
  lastUpdated: "2026-12-01T00:00:00Z",
  workMode: "hybrid",
  employmentType: "full_time",
  postedAt: null,
  isFresh: false,
  listing: false,
};

const MATCH: Match = { ...JOB, matchScore: 82, blockers: [], scoredAt: "2026-12-01T00:00:00Z", appliedAt: null };

function renderCard(locked: boolean, job: Job | Match = JOB, clickedOn: string | null = null) {
  return render(
    <JobCard
      job={job}
      clickedOn={clickedOn}
      arriving={false}
      leaving={false}
      onApply={vi.fn()}
      onMoveBack={vi.fn()}
      onAddProfile={vi.fn()}
      locked={locked}
    />,
  );
}

describe("JobCard for a job without a score", () => {
  it("locks a visitor's score behind adding a profile, with no blurred preview", () => {
    renderCard(true);
    expect(screen.getByRole("button", { name: /See your match score for Data Analyst/ })).toBeTruthy();
    expect(screen.queryByText(/why you’d fit/i)).toBeNull();
  });

  it("shows a signed-in user's ungraded job plainly, with no score or lock", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: /See your match score/ })).toBeNull();
    expect(screen.queryByRole("img", { name: /Match score/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Apply/ })).toBeTruthy();
  });

  it("says where Apply goes: the employer's site, or a role's listing", () => {
    renderCard(false);
    expect(screen.getByRole("link", { name: /to Data Analyst at Acme \(opens the employer’s site in a new tab\)$/ })).toBeTruthy();
  });

  it("renders a role as listed like any job, its Apply saying it opens the listing", () => {
    renderCard(false, { ...JOB, listing: true });
    expect(screen.getByRole("link", { name: /to Data Analyst at Acme \(opens the job listing in a new tab\)$/ })).toBeTruthy();
    expect(screen.getByText("Data Analyst")).toBeTruthy();
  });
});

describe("JobCard for a match", () => {
  it("says Apply opens the job and moves it to Applied, for a match and a visitor's job", () => {
    renderCard(false, MATCH);
    expect(
      screen.getByRole("link", {
        name: /^Apply\s*to Data Analyst at Acme \(opens the employer’s site in a new tab and moves it to Applied\)$/,
      }),
    ).toBeTruthy();
    renderCard(true);
    expect(screen.getAllByRole("link", { name: /and moves it to Applied\)$/ })).toHaveLength(2);
  });

  it("on Applied, offers the job's page and says when it was applied to", () => {
    renderCard(false, MATCH, "4 Dec");
    expect(
      screen.getByRole("link", { name: /^View job\s*for Data Analyst at Acme \(opens the employer’s site in a new tab\)$/ }),
    ).toBeTruthy();
    expect(screen.getByText("Applied on 4 Dec")).toBeTruthy();
  });

  it("shows the score and the tags, and no notes", () => {
    const { container } = renderCard(false, MATCH);
    expect(screen.getByRole("img", { name: "Match score 82 out of 100" })).toBeTruthy();
    expect([...container.querySelectorAll(".mc")].map((tag) => tag.getAttribute("data-c"))).toEqual(["blue", "teal"]);
    expect(screen.queryByText(/Why you’d fit|Before you apply/)).toBeNull();
  });

  it("shows blockers as red chips after the normal tags", () => {
    const { container } = renderCard(false, { ...MATCH, blockers: ["Needs AHPRA", "2+ yrs experience"] });
    const tags = [...container.querySelectorAll(".mc")];
    expect(tags.map((tag) => tag.getAttribute("data-c"))).toEqual(["blue", "teal", "block", "block"]);
    expect(tags[2]!.textContent).toBe("Dealbreaker: Needs AHPRA");
    expect(tags[2]!.querySelector("svg")).toBeTruthy();
  });
});
