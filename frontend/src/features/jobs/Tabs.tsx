import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { TABS, type Tab } from "./useJobList";

const LABEL: Record<Tab, string> = { yours: "Yours", more: "More roles", clicked: "Clicked" };

// Three equal tabs: the selected one sits on a white pill that only ever slides (a transform), never resizes.
export function Tabs({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  const pill = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const was = useRef<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const ind = pill.current;
    const selected = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!ind || !selected) return;
    const to = { x: selected.offsetLeft, w: selected.offsetWidth };
    const from = was.current ?? to;
    ind.style.width = `${to.w}px`;
    ind.style.transition = "none";
    ind.style.transform = `translateX(${from.x}px)`;
    if (from.x !== to.x) {
      void ind.offsetWidth;
      ind.style.transition = "";
      ind.style.transform = `translateX(${to.x}px)`;
    }
    was.current = to;
  }, [tab]);

  // The tabs change size when the fonts load or the window resizes: the pill follows them without sliding.
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const follow = new ResizeObserver(() => {
      const ind = pill.current;
      const selected = el.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!ind || !selected) return;
      was.current = { x: selected.offsetLeft, w: selected.offsetWidth };
      ind.style.transition = "none";
      ind.style.width = `${was.current.w}px`;
      ind.style.transform = `translateX(${was.current.x}px)`;
    });
    follow.observe(el);
    return () => follow.disconnect();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]!;
    onTab(next);
    list.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };

  return (
    <div className="tabs" role="tablist" aria-label="Jobs" ref={list} onKeyDown={onKeyDown}>
      <span className="tab-ind" aria-hidden="true" ref={pill} />
      {TABS.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          className="seg"
          data-tab={id}
          id={`tab-${id}`}
          aria-selected={tab === id}
          aria-controls="tab-panel"
          tabIndex={tab === id ? 0 : -1}
          onClick={(event) => {
            onTab(id);
            event.currentTarget.focus({ preventScroll: true });
          }}
        >
          {LABEL[id]}
        </button>
      ))}
    </div>
  );
}
