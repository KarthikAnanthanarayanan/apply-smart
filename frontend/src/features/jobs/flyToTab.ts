import { stillMotion } from "../../lib/motion";

const FLY_MS = 720;
const LIFT_UNTIL = 0.14; // the share of the flight spent lifting off the list
const STEPS = 10; // points along the arc
const END_SCALE = 0.16;
const ARC_PX = 70; // how far past the tab the arc pulls before it drops in
const EDGE_PX = 8; // where it flies to when the list has scrolled the tab out of view
const LANDED_MS = 700;
const GAP_MS = 280;
const GAP_DELAY_MS = 90;
const SWITCH_MS = 150; // long enough for the browser to have moved to a tab Apply opened
const BACK_MS = 350; // a beat after the user comes back, so the motion isn't missed

// Apply's motion: a copy of the card lifts off the list and arcs, shrinking, into the tab it moves to, which pops as it
// lands. The copy is a plain div (no data-id, inert), so nothing that looks for the card finds it. Nothing with
// reduced motion or without the Web Animations API.
export function flyToTab(card: HTMLElement, tab: string): void {
  const target = document.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
  if (stillMotion() || !target || typeof card.animate !== "function") return;
  const from = card.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = "job in instant flying";
  ghost.innerHTML = card.innerHTML;
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.append(ghost);

  // A quadratic curve from the card's centre to the tab's, pulled up past the tab so it drops in.
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = Math.max(to.top + to.height / 2, EDGE_PX) - (from.top + from.height / 2);
  const cx = dx * 0.2;
  const cy = Math.min(dy, 0) - ARC_PX;
  const frames: Keyframe[] = [
    { offset: 0, transform: "none", opacity: 1 },
    { offset: LIFT_UNTIL, transform: "translateY(-6px) scale(1.015)", opacity: 1 },
  ];
  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS;
    const x = 2 * (1 - t) * t * cx + t * t * dx;
    const y = 2 * (1 - t) * t * cy + t * t * dy - 6 * (1 - t);
    const scale = 1.015 - (1.015 - END_SCALE) * t * t;
    frames.push({
      offset: LIFT_UNTIL + (1 - LIFT_UNTIL) * t,
      transform: `translate(${x}px, ${y}px) scale(${scale})`,
      opacity: t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3,
    });
  }
  const flight = ghost.animate(frames, { duration: FLY_MS, easing: "cubic-bezier(.5,0,.25,1)" });
  const land = () => {
    ghost.remove();
    target.classList.add("got");
    setTimeout(() => target.classList.remove("got"), LANDED_MS);
  };
  flight.finished.then(land, () => ghost.remove());
}

// Closes the space a card leaves: it shrinks to nothing, then the list can drop it without a jump.
export function closeGap(card: HTMLElement): Promise<void> {
  if (stillMotion() || typeof card.animate !== "function") return Promise.resolve();
  const { height } = card.getBoundingClientRect();
  const gap = card.animate([{ height: `${height}px` }, { height: "0px", paddingTop: "0px", paddingBottom: "0px" }], {
    duration: GAP_MS,
    delay: GAP_DELAY_MS,
    easing: "cubic-bezier(.4,0,.2,1)",
    fill: "forwards",
  });
  return gap.finished.then(
    () => undefined,
    () => undefined,
  );
}

// Resolves once the user can see this page: at once when Apply's tab opened behind it (a Cmd, Ctrl or middle click),
// or a beat after they come back to it when the browser moved them to that tab, as it does for any link a page opens.
export function whenBack(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => {
      if (document.visibilityState !== "hidden") {
        resolve();
        return;
      }
      const onVisible = () => {
        if (document.visibilityState === "hidden") return;
        document.removeEventListener("visibilitychange", onVisible);
        setTimeout(resolve, BACK_MS);
      };
      document.addEventListener("visibilitychange", onVisible);
    }, SWITCH_MS);
  });
}
