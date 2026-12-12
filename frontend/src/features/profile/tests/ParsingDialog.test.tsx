import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParsingDialog } from "../ParsingDialog";

const HYPE_MS = 3200;

afterEach(() => vi.useRealTimers());

const state = { kind: "parsing" as const, file: "liam.pdf", step: 1 };
const hype = (container: HTMLElement) => container.querySelector(".hype")!;

describe("ParsingDialog", () => {
  it("rotates the motivating lines above the steps, one at a time, for as long as it's open", () => {
    vi.useFakeTimers();
    const { container } = render(<ParsingDialog state={state} employers={1132} />);
    const lines = ["This is LinkedIn on steroids.", "Finding the best jobs you’d never have seen."];
    expect(hype(container).nextElementSibling?.className).toBe("progress"); // above the progress bar and the steps
    expect(hype(container).querySelectorAll(".hype-t")).toHaveLength(1);
    expect(hype(container).textContent).toBe(lines[0]);
    const first = hype(container).querySelector(".hype-t");
    act(() => vi.advanceTimersByTime(HYPE_MS));
    expect(hype(container).textContent).toBe(lines[1]);
    expect(hype(container).querySelector(".hype-t")).not.toBe(first); // a new line, so it rises in afresh
    act(() => vi.advanceTimersByTime(HYPE_MS * 2));
    expect(hype(container).textContent).toBe("Reading 1,132 career sites so you don’t have to.");
    act(() => vi.advanceTimersByTime(HYPE_MS));
    expect(hype(container).textContent).toBe(lines[0]); // and round again while the resume is still being read
  });

  it("leaves out the career sites line until their count is known", () => {
    vi.useFakeTimers();
    const { container } = render(<ParsingDialog state={state} employers={null} />);
    act(() => vi.advanceTimersByTime(HYPE_MS * 3));
    expect(container.querySelector(".hype")!.textContent).toBe("This is LinkedIn on steroids.");
  });

  it("still shows the steps and the progress", () => {
    const { container } = render(<ParsingDialog state={state} employers={null} />);
    expect(container.querySelectorAll(".msteps li")).toHaveLength(4);
    expect(container.querySelector(".msteps li.done")?.textContent).toBe("Reading your resume, done");
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
  });
});
