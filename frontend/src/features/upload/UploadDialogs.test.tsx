import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChooseResumeDialog } from "./ChooseResumeDialog";
import { WorkingDialog } from "./WorkingDialog";

describe("upload dialogs", () => {
  it("shows a file problem as an alert", () => {
    render(
      <ChooseResumeDialog state={{ kind: "choose", reason: "", error: "That file isn’t a PDF or Word document." }} onFile={vi.fn()} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("That file isn’t a PDF or Word document.");
    expect(screen.getByText(/Every job gets a match score/)).toBeInTheDocument();
  });

  it("reports progress through the steps", () => {
    render(<WorkingDialog state={{ kind: "working", title: "Reading your resume", sub: "cv.pdf", steps: ["One", "Two"], step: 0 }} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText(", in progress")).toBeInTheDocument();
  });
});
