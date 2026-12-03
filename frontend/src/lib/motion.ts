export function stillMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
