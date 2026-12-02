import { DialogSpark } from "./icons/DialogSpark";

export function DialogBadge() {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 56,
        height: 56,
        borderRadius: "var(--r-lg)",
        background: "var(--tint)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <DialogSpark />
    </span>
  );
}
