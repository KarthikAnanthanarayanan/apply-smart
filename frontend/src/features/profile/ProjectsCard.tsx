import type { ResumeProfile } from "../../api/resume";
import { cardHead, cardTitle, emptyText } from "./cardStyles";

type Project = ResumeProfile["projects"][number];

function projectText(project: Project): string {
  if (project.name && project.description) return `${project.name}: ${project.description}`;
  return project.name || project.description;
}

export function ProjectsCard({ projects }: { projects: Project[] }) {
  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <h2 style={cardTitle}>Projects</h2>
      </div>
      {projects.length === 0 && <p style={emptyText}>Nothing added yet.</p>}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {projects.map((project, i) => (
          <article key={`${project.name}-${i}`} className="lp-item">
            <p
              style={{
                margin: 0,
                fontFamily: "Inter, system-ui, sans-serif",
                fontSize: 15,
                fontWeight: 500,
                lineHeight: 1.55,
                color: "var(--ink)",
              }}
            >
              {projectText(project)}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
