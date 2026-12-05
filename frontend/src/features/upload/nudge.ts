import { stillMotion } from "../../lib/motion";

const NUDGE_AFTER_MS = 700; // once Add your profile has arrived

// After "See score": brings "Choose your resume" into view and sets it pulsing three times (app.css), so the next step
// is obvious. It takes focus too, so Enter opens the file chooser. Choosing a file stops it.
export function nudgeUpload(): void {
  setTimeout(() => {
    const button = document.querySelector<HTMLElement>(".welcome .upl");
    if (!button) return;
    const box = button.getBoundingClientRect();
    if (box.top < 80 || box.bottom > window.innerHeight - 24)
      button.scrollIntoView({ behavior: stillMotion() ? "auto" : "smooth", block: "center" });
    button.querySelector("input")?.focus({ preventScroll: true });
    const root = document.documentElement;
    root.classList.add("nudge-upload");
    const stop = (event: Event) => {
      if (!(event.target as Element).closest?.(".upl")) return;
      root.classList.remove("nudge-upload");
      document.removeEventListener("change", stop, true);
    };
    document.addEventListener("change", stop, true);
  }, NUDGE_AFTER_MS);
}
