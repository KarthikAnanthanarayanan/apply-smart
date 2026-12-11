import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Typewriter } from "../Typewriter";

const LINES = ["Every Australian job", "Every Australian internship"];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const text = (container: HTMLElement) => container.querySelector(".tw-text")?.textContent ?? "";
const heading = (container: HTMLElement) => container.querySelector("h1")!;

describe("Typewriter", () => {
  it("names the heading with its steady line while it types", () => {
    vi.useFakeTimers();
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="names" settle />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Every Australian internship");
    expect(container.querySelector(".tw-text")?.getAttribute("aria-hidden")).toBe("true");
    act(() => void vi.advanceTimersByTime(200));
    expect(text(container).length).toBeGreaterThan(0);
    expect(LINES[0]!.startsWith(text(container))).toBe(true);
    expect(heading(container).classList.contains("tw-busy")).toBe(true);
  });

  it("deletes only back to what the next line shares, then types the rest", () => {
    vi.useFakeTimers();
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="shared" settle />);
    act(() => void vi.advanceTimersByTime(1500));
    expect(text(container)).toBe("Every Australian job");
    let shortest = text(container);
    for (let ms = 0; ms < 6000 && text(container) !== LINES[1]; ms += 10) {
      act(() => void vi.advanceTimersByTime(10));
      if (text(container).length < shortest.length) shortest = text(container);
    }
    expect(shortest).toBe("Every Australian ");
    expect(text(container)).toBe(LINES[1]);
  });

  it("settles on the last line with no caret, and doesn't play the same state again", () => {
    vi.useFakeTimers();
    const first = render(<Typewriter id="h" className="title" lines={LINES} state="settles" settle />);
    act(() => void vi.advanceTimersByTime(8000));
    expect(text(first.container)).toBe(LINES[1]);
    expect(heading(first.container).classList.contains("tw-done")).toBe(true);
    first.unmount();
    const again = render(<Typewriter id="h" className="title" lines={LINES} state="settles" settle />);
    expect(text(again.container)).toBe(LINES[1]);
    expect(heading(again.container).classList.contains("tw-done")).toBe(true);
  });

  it("keeps going round while it isn't settling", () => {
    vi.useFakeTimers();
    const { container } = render(<Typewriter id="h" className="title" lines={["One", "Two"]} state="loops" settle={false} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("One");
    const seen = new Set<string>();
    for (let ms = 0; ms < 12000; ms += 20) {
      act(() => void vi.advanceTimersByTime(20));
      seen.add(text(container));
    }
    expect(seen.has("One") && seen.has("Two")).toBe(true);
    expect(heading(container).classList.contains("tw-done")).toBe(false);
  });

  it("starts again from the new state's first line", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Typewriter id="h" className="title" lines={["Old line"]} state="old" settle />);
    act(() => void vi.advanceTimersByTime(2000));
    rerender(<Typewriter id="h" className="title" lines={["New line", "Last"]} state="new" settle />);
    for (let ms = 0; ms < 3000 && text(container) !== "New line"; ms += 10) act(() => void vi.advanceTimersByTime(10));
    expect(text(container)).toBe("New line");
  });

  it("shows the steady line, still, with reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="still" settle />);
    expect(text(container)).toBe(LINES[1]);
    expect(heading(container).classList.contains("tw-busy")).toBe(false);
  });
});
