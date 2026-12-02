import { cardHead, cardSubtitle, cardTitle } from "./cardStyles";

export function EducationCard({ education }: { education: string[] }) {
  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <div style={{ minWidth: 0 }}>
          <h2 style={cardTitle}>Education</h2>
          <p style={cardSubtitle}>Used to check rules like “penultimate year only”.</p>
        </div>
      </div>
      <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
        {education.map((entry) => (
          <li key={entry} className="lp-item" style={{ fontSize: 15, fontWeight: 500, lineHeight: 1.5, color: "var(--ink)" }}>
            {entry}
          </li>
        ))}
      </ul>
    </section>
  );
}
