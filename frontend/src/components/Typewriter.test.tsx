import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Typewriter } from "./Typewriter";

const LINES = ["First line", "Second"];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Typewriter", () => {
  it("names the heading with the first line only, while it types", () => {
    vi.useFakeTimers();
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="a" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("First line");
    expect(container.querySelector(".tw-text")?.getAttribute("aria-hidden")).toBe("true");
    act(() => void vi.advanceTimersByTime(250));
    const typed = container.querySelector(".tw-text")?.textContent ?? "";
    expect(typed.length).toBeGreaterThan(0);
    expect("First line".startsWith(typed)).toBe(true);
    expect(container.querySelector("h1")?.classList.contains("tw-busy")).toBe(true);
  });

  it("types the line, holds it with the caret blinking, then deletes it and types the next", () => {
    vi.useFakeTimers();
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="a" />);
    const text = () => container.querySelector(".tw-text")?.textContent;
    act(() => void vi.advanceTimersByTime(2000));
    expect(text()).toBe("First line");
    expect(container.querySelector("h1")?.classList.contains("tw-busy")).toBe(false);
    for (let ms = 0; ms < 6000 && text() !== "Second"; ms += 20) act(() => void vi.advanceTimersByTime(20));
    expect(text()).toBe("Second");
  });

  it("starts again from the new state's first line", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Typewriter id="h" className="title" lines={LINES} state="a" />);
    act(() => void vi.advanceTimersByTime(2000));
    rerender(<Typewriter id="h" className="title" lines={["Next state"]} state="b" />);
    act(() => void vi.advanceTimersByTime(24 * 11 + 280 + 1000));
    expect(container.querySelector(".tw-text")?.textContent).toBe("Next state");
  });

  it("shows the first line, still, with reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { container } = render(<Typewriter id="h" className="title" lines={LINES} state="a" />);
    expect(container.querySelector(".tw-text")?.textContent).toBe("First line");
    expect(container.querySelector("h1")?.classList.contains("tw-busy")).toBe(false);
  });
});
