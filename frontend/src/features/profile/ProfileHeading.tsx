export function ProfileHeading({ displayName, initials }: { displayName: string; initials: string }) {
  return (
    <section
      className="lp-card"
      aria-labelledby="pr-h"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px 20px" }}
    >
      <span
        aria-hidden="true"
        style={{
          flex: "0 0 64px",
          width: 64,
          height: 64,
          borderRadius: "var(--r-lg)",
          background: "var(--brand)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "Figtree, Inter, system-ui, sans-serif",
          fontWeight: 800,
          fontSize: 24,
          color: "var(--surface)",
        }}
      >
        {initials}
      </span>
      <div style={{ flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <h1 id="pr-h" className="lp-title" style={{ fontSize: "clamp(26px, 3.4vw, 34px)", textAlign: "left" }}>
          {displayName}
        </h1>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "var(--slate)" }}>
          This is what we match against. Change anything and we’ll rescore your feed.
        </p>
      </div>
    </section>
  );
}
