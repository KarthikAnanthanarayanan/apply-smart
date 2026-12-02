import type { ResumeRole } from "../../api/resume";
import { cardHead, cardTitle, emptyText } from "./cardStyles";
import { ExperienceItem } from "./ExperienceItem";

export function ExperienceCard({ experience }: { experience: ResumeRole[] }) {
  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <h2 style={cardTitle}>Experience</h2>
      </div>
      {experience.length === 0 && <p style={emptyText}>Nothing added yet.</p>}
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
        {experience.map((role, i) => (
          <ExperienceItem key={`${role.title}-${i}`} role={role} />
        ))}
      </ol>
    </section>
  );
}
