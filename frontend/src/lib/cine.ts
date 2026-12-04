import { stillMotion } from "./motion";

// The cinematic intro: while a page's art plays, it eases in a touch closer; then it eases back out and the page scrolls
// down to its content. Once per page per session, never once the person has scrolled, clicked or typed, and never with
// reduced motion.
export const CINE_TOTAL_MS = 260 + 420; // the zoom-out starting, to settled on the content
const SCROLL_AFTER_MS = 260;
// Clicking these starts another page's intro, so they don't count as the person taking over.
const NAVIGATION = "#nav-jobs, #nav-how, #cta, #avatar, #pmenu, #home, [data-nav]";

const cine = { done: new Set<string>(), active: null as string | null, user: false };

for (const type of ["wheel", "touchmove", "keydown", "pointerdown"] as const) {
  window.addEventListener(
    type,
    (event) => {
      if (type === "pointerdown" && (event.target as Element | null)?.closest?.(NAVIGATION)) return;
      cine.user = true;
    },
    { passive: true },
  );
}

// Whether the person has scrolled, clicked or typed since the intro started.
export function userTookOver(): boolean {
  return cine.user;
}

export function cineStart(view: string): boolean {
  if (stillMotion() || cine.done.has(view) || window.scrollY > 40) return false;
  cine.user = false;
  cine.active = view;
  document.getElementById("hero")?.classList.add("cine");
  return true;
}

// Ends the page's intro, if it's playing: the art zooms back out, then the page settles on its content.
export function cineEnd(view: string, currentView: () => string): boolean {
  if (cine.active !== view) return false;
  cine.active = null;
  cine.done.add(view);
  document.getElementById("hero")?.classList.remove("cine");
  setTimeout(() => {
    if (cine.user || currentView() !== view) return;
    const target = document.querySelector("#view .card, #view .narrow");
    if (!target) return;
    const header = document.querySelector(".hdr")?.getBoundingClientRect().height ?? 0;
    const top = target.getBoundingClientRect().top;
    if (top + 132 <= window.innerHeight) return; // the headline is already in view
    window.scrollTo({ top: top + window.scrollY - header - 12, behavior: "smooth" });
  }, SCROLL_AFTER_MS);
  return true;
}

// The page changed while its intro played: the art goes back to its size, and the intro can play on the next visit.
export function cineCancel(view: string): void {
  if (cine.active !== view) return;
  cine.active = null;
  document.getElementById("hero")?.classList.remove("cine");
}
