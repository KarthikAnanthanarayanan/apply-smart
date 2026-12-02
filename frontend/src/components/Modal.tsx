import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Cross } from "./icons/Cross";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])';

interface Props {
  origin: string;
  closable: boolean;
  focusKey: string;
  close: () => void;
  children: ReactNode;
}

function firstFocus(root: HTMLElement): HTMLElement {
  return (
    root.querySelector<HTMLElement>("[data-autofocus]") ??
    root.querySelector<HTMLElement>(".lp-x") ??
    root.querySelector<HTMLElement>(FOCUSABLE) ??
    root
  );
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  return all.filter((el) => el.offsetParent !== null || el.classList.contains("lp-file"));
}

export function Modal({ origin, closable, focusKey, close, children }: Props) {
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (dialog.current) firstFocus(dialog.current).focus();
  }, [focusKey]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && closable) {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = focusableIn(dialog.current);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <button type="button" className="lp-scrim" tabIndex={-1} aria-label="Close" onClick={() => closable && close()} />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="m-h"
        className="lp-dialog"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={{ transformOrigin: origin }}
      >
        {closable && (
          <button
            type="button"
            className="lp-x lp-x-light"
            aria-label="Close"
            onClick={close}
            style={{ position: "absolute", top: 12, right: 12 }}
          >
            <Cross />
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
