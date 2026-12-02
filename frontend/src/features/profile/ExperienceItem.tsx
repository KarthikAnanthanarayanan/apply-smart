import type { ResumeRole } from "../../api/resume";
import { datesText } from "../../lib/format";

export function ExperienceItem({ role }: { role: ResumeRole }) {
  return (
    <li className="lp-item">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: "6px 12px" }}>
        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontWeight: 700, fontSize: 15, color: "var(--ink)" }}>
            {role.title || "Untitled role"} <span style={{ fontWeight: 500, color: "var(--slate)" }}>· {role.company || "Company"}</span>
          </span>
          <span style={{ font: "500 13px Inter, system-ui, sans-serif", color: "var(--slate)" }}>{datesText(role.start, role.end)}</span>
        </div>
      </div>
      {role.highlights.length > 0 && (
        <ul style={{ margin: 0, padding: "0 0 0 18px", display: "flex", flexDirection: "column", gap: 4 }}>
          {role.highlights.map((point) => (
            <li
              key={point}
              style={{ fontFamily: "Inter, system-ui, sans-serif", fontSize: 15, fontWeight: 500, lineHeight: 1.5, color: "var(--ink)" }}
            >
              {point}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
