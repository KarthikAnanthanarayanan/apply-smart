export function StepMark({ done }: { done: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        flex: "0 0 22px",
        width: 22,
        height: 22,
        borderRadius: "var(--r-md)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: done ? "var(--brand)" : "var(--line)",
        transition: "background 240ms var(--ease)",
      }}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--surface)", opacity: done ? 1 : 0 }}
      >
        <path d="M5 12l5 5L20 7" />
      </svg>
    </span>
  );
}
