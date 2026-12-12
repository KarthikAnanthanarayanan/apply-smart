import { flushSync } from "react-dom";
import { stillMotion } from "../../lib/motion";

const FLY_MS = 720;

export const canAnimate = (el: Element | null): el is HTMLElement =>
  !!el && !stillMotion() && typeof (el as HTMLElement).animate === "function";

// Apply's motion: a copy of the card lifts, shrinks and flies into the tab it moves to, the card's own place held
// empty meanwhile. The copy is a plain div (no data-id, inert), so nothing that looks for the card finds it.
export async function flyToTab(card: HTMLElement, tab: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(`.tabs [data-tab="${tab}"]`);
  if (!canAnimate(card) || !target) return;
  const from = card.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = `${card.className} fly`;
  ghost.innerHTML = card.innerHTML;
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.style.cssText = `position:fixed;left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;margin:0;z-index:65;pointer-events:none`;
  document.body.append(ghost);
  card.style.visibility = "hidden";
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const flight = ghost.animate(
    [
      { transform: "translate(0,0) scale(1)", opacity: 1, boxShadow: "0 0 0 rgba(15,23,42,0)" },
      { transform: "translate(0,-10px) scale(1.02)", opacity: 1, boxShadow: "0 18px 40px -12px rgba(15,23,42,.28)", offset: 0.18 },
      { transform: `translate(${dx}px,${dy}px) scale(0.08)`, opacity: 0.15, boxShadow: "0 0 0 rgba(15,23,42,0)" },
    ],
    { duration: FLY_MS, easing: "cubic-bezier(.55,0,.25,1)", fill: "forwards" },
  );
  try {
    await flight.finished;
  } catch {
    // cancelled: the card goes all the same
  } finally {
    ghost.remove();
  }
}

// The way back: a card that has just returned to its place glides out of the tab it had gone to and settles there.
export function flyFromTab(card: HTMLElement, tab: string): void {
  const source = document.querySelector<HTMLElement>(`.tabs [data-tab="${tab}"]`);
  if (!canAnimate(card) || !source) return;
  const from = source.getBoundingClientRect();
  const to = card.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  card.animate(
    [
      { transform: `translate(${dx}px,${dy}px) scale(0.08)`, opacity: 0.15 },
      { transform: "translate(0,-6px) scale(1.01)", opacity: 1, offset: 0.82 },
      { transform: "none", opacity: 1 },
    ],
    { duration: FLY_MS, easing: "cubic-bezier(.22,1,.36,1)" },
  );
}

// The row of a job in the list shown, if it's there.
export function cardOf(jobId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`article.job[data-id="${jobId.replace(/["\\]/g, "\\$&")}"]`);
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("article.job[data-id]")];
}

// Takes a row out of the list (update, run at once) and lets the rows below glide up into their new places (FLIP).
export function closeUp(update: () => void): void {
  const before = new Map(rows().map((row) => [row.dataset.id!, row.getBoundingClientRect().top]));
  flushSync(update);
  for (const row of rows()) {
    const was = before.get(row.dataset.id!);
    if (was === undefined || !canAnimate(row)) continue;
    const d = was - row.getBoundingClientRect().top;
    if (Math.abs(d) > 1)
      row.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], {
        duration: 420,
        easing: "cubic-bezier(.22,1,.36,1)",
      });
  }
}
