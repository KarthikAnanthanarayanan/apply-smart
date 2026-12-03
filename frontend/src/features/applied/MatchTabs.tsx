import type { KeyboardEvent } from "react";
import type { MatchCounts, MatchView } from "../../api/matches";

const TABS: { view: MatchView; label: string }[] = [
  { view: "open", label: "Your matches" },
  { view: "applied", label: "Applied" },
];

export function MatchTabs({ view, counts, onView }: { view: MatchView; counts: MatchCounts | null; onView: (view: MatchView) => void }) {
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = TABS.findIndex((t) => t.view === view);
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -at, End: TABS.length - 1 - at }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = TABS[(at + step + TABS.length) % TABS.length]?.view ?? view;
    onView(next);
    document.getElementById(`lp-tab-${next}`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Your roles" className="lp-tabs">
      {TABS.map((tab) => {
        const on = tab.view === view;
        const n = counts?.[tab.view];
        return (
          <button
            key={tab.view}
            id={`lp-tab-${tab.view}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls="lp-feed"
            tabIndex={on ? 0 : -1}
            className="lp-seg"
            onClick={() => onView(tab.view)}
            onKeyDown={onKey}
            style={{
              background: on ? "var(--surface)" : "transparent",
              color: on ? "var(--ink)" : "var(--slate)",
              boxShadow: on ? "0 1px 2px color-mix(in srgb, var(--ink) 12%, transparent)" : "none",
            }}
          >
            {tab.label}
            {n !== undefined && (
              <>
                {" "}
                <span style={{ fontVariantNumeric: "tabular-nums" }}>({n.toLocaleString("en-AU")})</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
