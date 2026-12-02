import type { Job } from "../../api/jobs";

export function CompanyLine({ job }: { job: Job }) {
  const initial = (job.company ?? job.title).trim()[0]?.toUpperCase() ?? "?";
  return (
    <p style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, fontSize: 15, color: "var(--slate)", minWidth: 0 }}>
      <span
        aria-hidden="true"
        style={{
          flex: "0 0 20px",
          width: 20,
          height: 20,
          borderRadius: "var(--r-sm)",
          background: "var(--wash)",
          color: "var(--slate)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "Figtree, Inter, system-ui, sans-serif",
          fontWeight: 800,
          fontSize: 13,
        }}
      >
        {initial}
      </span>
      <span style={{ minWidth: 0, lineHeight: 1.35 }}>
        {job.company && <span style={{ color: "var(--ink)", fontWeight: 600 }}>{job.company}</span>}
        {job.company && job.location ? " · " : ""}
        {job.location}
      </span>
    </p>
  );
}
