import { stillMotion } from "./motion";

// The cinematic intro: while a page's art plays, it eases in a touch closer; then it eases back out and the page scrolls
// down to its content. Once per page per session, never once the person has scrolled, clicked or typed, and never with
// reduced motion.
// Clicking these starts another page's intro, so they don't count as the person taking over.
const NAVIGATION = "#nav-jobs, #nav-how, #cta, #avatar, #pmenu, #home, [data-nav]";

// user: whether the person has scrolled, clicked or typed since the intro started.
export const cine = { done: new Set<string>(), active: null as string | null, user: false };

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
  }, 260); // then the scroll takes about 420ms: HowPage waits for both
  return true;
}
