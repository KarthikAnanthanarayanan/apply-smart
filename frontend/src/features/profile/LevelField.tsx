import { LEVELS, type Level } from "../../api/profile";
import { levelLabel } from "../../lib/format";

export function LevelField({ level, onLevel }: { level: Level; onLevel: (level: Level) => void }) {
  return (
    <div role="radiogroup" aria-label="Level" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span className="lp-h3" aria-hidden="true">
        Level
      </span>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 4,
          background: "var(--tint)",
          borderRadius: "var(--r-md)",
          padding: 4,
          alignSelf: "flex-start",
        }}
      >
        {LEVELS.map((option) => {
          const on = level === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={on}
              className="lp-seg"
              onClick={() => onLevel(option)}
              style={{
                background: on ? "var(--surface)" : "transparent",
                color: on ? "var(--ink)" : "var(--slate)",
                boxShadow: on ? "0 1px 2px color-mix(in srgb, var(--ink) 12%, transparent)" : "none",
              }}
            >
              {levelLabel(option)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
