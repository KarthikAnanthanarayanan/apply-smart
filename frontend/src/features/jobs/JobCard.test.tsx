import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/jobs";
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
  workMode: null,
  employmentType: null,
  postedAt: null,
  isFresh: false,
  listing: false,
};

function renderCard(locked: boolean, job: Job = JOB) {
  render(
    <JobCard
      job={job}
      clickedOn={null}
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
  it("locks a visitor's score and reasons behind adding a profile", () => {
    renderCard(true);
    expect(screen.getByRole("button", { name: /See your match score for Data Analyst/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /See why you’d fit/ })).toBeTruthy();
  });

  it("shows a signed-in user's ungraded job plainly, with no score or lock", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: /See your match score/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /See why you’d fit/ })).toBeNull();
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
