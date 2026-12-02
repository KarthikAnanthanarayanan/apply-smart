import { FloatingBar } from "../../components/FloatingBar";

export function UnsavedChangesBar({ discard, save }: { discard: () => void; save: () => void }) {
  return (
    <FloatingBar label="Unsaved changes" text="You have unsaved changes" maxWidth={760}>
      <button type="button" className="lp-barbtn" onClick={discard}>
        Discard
      </button>
      <button
        type="button"
        className="lp-choose"
        onClick={save}
        style={{ minHeight: 44, padding: "0 18px", fontSize: 15, border: 0, background: "var(--brand)" }}
      >
        Save and rescore
      </button>
    </FloatingBar>
  );
}
