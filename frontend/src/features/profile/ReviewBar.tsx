import { FloatingBar } from "../../components/FloatingBar";

export function ReviewBar({ confirm }: { confirm: () => void }) {
  return (
    <FloatingBar label="Confirm your profile" text="Looks right?" maxWidth={760}>
      <button
        type="button"
        className="lp-choose"
        onClick={confirm}
        style={{ minHeight: 44, padding: "0 20px", fontSize: 15, border: 0, background: "var(--brand)" }}
      >
        Find my matches
      </button>
    </FloatingBar>
  );
}
