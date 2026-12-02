export function LockedScore({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="lp-lock"
      onClick={onClick}
      aria-label={`See your match score for ${title}. Create your profile to see it.`}
    >
      <span style={{ position: "relative", width: 56, height: 56, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <svg width="56" height="56" viewBox="0 0 72 72" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
          <circle
            cx="36"
            cy="36"
            r="30"
            fill="none"
            strokeWidth="7"
            strokeDasharray="4 7"
            strokeLinecap="round"
            style={{ stroke: "var(--line)" }}
          />
        </svg>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
          style={{ stroke: "var(--navy)" }}
        >
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </span>
      <span style={{ font: "600 13px Inter, sans-serif", color: "var(--navy-deep)" }}>Your match</span>
    </button>
  );
}
