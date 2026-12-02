export function FileBadge({ fileName }: { fileName: string | null }) {
  return (
    <span
      aria-hidden="true"
      style={{
        flex: "0 0 44px",
        width: 44,
        height: 52,
        borderRadius: "var(--r-md)",
        background: "var(--surface)",
        border: "1px solid var(--line)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        paddingBottom: 6,
        boxSizing: "border-box",
        font: "700 13px Inter, system-ui, sans-serif",
        color: "var(--slate)",
      }}
    >
      {/\.docx?$/i.test(fileName ?? "") ? "DOC" : "PDF"}
    </span>
  );
}
