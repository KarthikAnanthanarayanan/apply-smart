export function stillMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function scrollToTop(smooth: boolean): void {
  try {
    window.scrollTo({ top: 0, behavior: smooth && !stillMotion() ? "smooth" : "auto" });
  } catch {
    window.scrollTo(0, 0);
  }
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
