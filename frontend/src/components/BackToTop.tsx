import { scrollToTop } from "../lib/motion";
import { UpArrow } from "./icons/UpArrow";

export function BackToTop({ shown, raised }: { shown: boolean; raised: boolean }) {
  return (
    <button
      type="button"
      className="lp-totop"
      aria-label="Back to top"
      aria-hidden={!shown}
      tabIndex={shown ? 0 : -1}
      onClick={() => scrollToTop(true)}
      style={{
        opacity: shown ? 1 : 0,
        transform: shown ? "translateY(0)" : "translateY(8px)",
        pointerEvents: shown ? "auto" : "none",
        bottom: raised ? 92 : 24,
      }}
    >
      <UpArrow />
    </button>
  );
}
