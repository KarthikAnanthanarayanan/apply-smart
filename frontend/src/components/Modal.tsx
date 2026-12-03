import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { CrossIcon } from "./Icons";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])';

interface Props {
  closing: boolean; // scaling out
  closable: boolean; // Esc, the scrim and the close button close it; the parsing dialog can't be closed
  focusKey: string; // focus moves into the dialog again when this changes
  onClose: () => void;
  children: ReactNode;
}

// The scrim fades and the panel scales in from .96; it closes faster than it opens. Tab stays inside it.
export function Modal({ closing, closable, focusKey, onClose, children }: Props) {
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    const first = root.querySelector<HTMLElement>("[data-autofocus]") ?? root;
    first.focus({ preventScroll: true });
  }, [focusKey]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && closable) {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className={`modal${closing ? " closing" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && closable) onClose();
      }}
    >
      <div ref={dialog} className="dialog" role="dialog" aria-modal="true" aria-labelledby="m-h" tabIndex={-1} onKeyDown={onKeyDown}>
        {closable && (
          <button type="button" className="x" aria-label="Close" onClick={onClose}>
            <CrossIcon />
          </button>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>{children}</div>
      </div>
    </div>
  );
}
