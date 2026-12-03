interface Props {
  open: boolean;
  jobsRead: string;
  employers: string;
  standardTitles: string;
  scored: string | null;
}

const STEPS = [
  ["01", "Read", "Every open job pulled straight from employers’ own boards"],
  ["02", "Understood", null],
  ["03", "Shortlisted", "Once you add your resume, the roles closest to you"],
  ["04", "Scored", "Each one read against your resume, with reasons and checks"],
] as const;

const statBox = {
  flex: "1 1 160px",
  minWidth: 0,
  background: "var(--surface)",
  border: "1px solid var(--line)",
  borderRadius: "var(--r-md)",
  padding: "14px 16px",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  gap: 4,
  textAlign: "left",
} as const;

export function HowItWorksDrawer(props: Props) {
  const { open } = props;
  return (
    <div
      id="lp-engine"
      className="lp-drawer"
      aria-hidden={!open}
      inert={!open}
      style={{
        background: "var(--surface)",
        borderTop: "1px solid var(--line)",
        maxHeight: open ? 900 : 0,
        opacity: open ? 1 : 0,
        transform: open ? "translateY(0)" : "translateY(-8px)",
        overflow: "hidden",
      }}
    >
      <ol
        style={{
          margin: "0 auto",
          padding: "16px var(--gutter) 20px",
          maxWidth: "var(--page-max)",
          boxSizing: "border-box",
          listStyle: "none",
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <li style={{ flex: "1 1 100%", display: "flex", flexWrap: "wrap", gap: 10, padding: 0, background: "none", border: 0 }}>
          {[
            [props.jobsRead, "jobs read overnight"],
            [props.employers, "employer job boards"],
            ...(props.scored === null ? [] : [[props.scored, "scored for you so far"]]),
          ].map(([figure, label]) => (
            <div key={label} style={statBox}>
              <span style={{ font: "600 24px Inter, system-ui, sans-serif", letterSpacing: "-0.02em", color: "var(--navy)" }}>
                {figure}
              </span>
              <span style={{ fontSize: 13, color: "var(--slate)" }}>{label}</span>
            </div>
          ))}
        </li>
        {STEPS.map(([num, title, text]) => (
          <li
            key={num}
            style={{
              flex: "1 1 200px",
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              gap: 6,
              textAlign: "left",
              background: "var(--surface)",
              border: "1px solid var(--line)",
              borderRadius: "var(--r-md)",
              padding: "14px 16px",
              boxSizing: "border-box",
            }}
          >
            <span style={{ font: "600 13px Inter, system-ui, sans-serif", color: "var(--brand)" }}>{num}</span>
            <span style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>{title}</span>
            <span style={{ fontSize: 13, lineHeight: 1.45, color: "var(--slate)" }}>
              {text ?? `Each job title mapped to one of ${props.standardTitles} standard roles`}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
