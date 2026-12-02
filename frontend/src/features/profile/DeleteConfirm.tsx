import type { RefObject } from "react";

interface Props {
  deleting: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  cancel: () => void;
  confirm: () => void;
}

export function DeleteConfirm({ deleting, cancelRef, cancel, confirm }: Props) {
  return (
    <div
      role="alertdialog"
      aria-labelledby="del-t"
      aria-describedby="del-d"
      style={{
        border: "1.5px solid var(--danger)",
        background: "var(--surface)",
        borderRadius: "var(--r-md)",
        padding: "16px 18px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <p id="del-t" style={{ margin: 0, fontWeight: 700, color: "var(--ink)" }}>
        Delete your account?
      </p>
      <p id="del-d" style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "var(--ink)" }}>
        This deletes your resume, profile and matches, and takes you back to the start.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button type="button" className="lp-ghost" ref={cancelRef} onClick={cancel} disabled={deleting}>
          Keep my account
        </button>
        <button
          type="button"
          className="lp-choose"
          onClick={confirm}
          disabled={deleting}
          style={{ minHeight: 48, padding: "0 20px", border: 0, background: "var(--danger)" }}
        >
          {deleting ? "Deleting…" : "Delete and start over"}
        </button>
      </div>
    </div>
  );
}
