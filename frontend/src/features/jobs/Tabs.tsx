import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { ListIcon, OutIcon, TargetIcon } from "../../components/Icons";
import { TABS, type Tab } from "./useJobList";

const LABEL: Record<Tab, string> = { yours: "Yours", more: "More roles", clicked: "Clicked" };
const ICON: Record<Tab, () => React.JSX.Element> = { yours: TargetIcon, more: ListIcon, clicked: () => <OutIcon size={16} /> };

// The selected tab sits on a navy pill that slides from the tab before.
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
    ind.style.transition = "none";
    ind.style.transform = `translateX(${from.x}px)`;
    ind.style.width = `${from.w}px`;
    if (from.x !== to.x || from.w !== to.w) {
      void ind.offsetWidth;
      ind.style.transition = "";
      ind.style.transform = `translateX(${to.x}px)`;
      ind.style.width = `${to.w}px`;
    }
    was.current = to;
  }, [tab]);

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
      {TABS.map((id) => {
        const Icon = ICON[id];
        return (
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
            onClick={() => onTab(id)}
          >
            <Icon />
            {LABEL[id]}
          </button>
        );
      })}
    </div>
  );
}
