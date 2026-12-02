import { FloatingBar } from "../../components/FloatingBar";
import { Cross } from "../../components/icons/Cross";

export function PersonalMatchesBar({ onCreate, onClose }: { onCreate: () => void; onClose: () => void }) {
  return (
    <FloatingBar label="Personal matches" text="Get your personal matches">
      <button
        type="button"
        className="lp-choose"
        onClick={onCreate}
        style={{ minHeight: 44, padding: "0 18px", fontSize: 15, border: 0, background: "var(--brand)" }}
      >
        Create my profile
      </button>
      <button type="button" className="lp-x" aria-label="Close" onClick={onClose}>
        <Cross />
      </button>
    </FloatingBar>
  );
}
