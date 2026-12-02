import { ArrowRight } from "../../components/icons/ArrowRight";

export function LockedPreview({ onUnlock }: { onUnlock: () => void }) {
  return (
    <div className="lp-preview">
      <div aria-hidden="true" className="lp-blur">
        <p>Your experience lines up with what this team is looking for in the role.</p>
        <p>One thing in the ad is worth checking against your resume before you apply.</p>
      </div>
      <button type="button" className="lp-unlock" onClick={onUnlock}>
        See why you’d fit
        <ArrowRight size={15} strokeWidth={2.2} />
      </button>
    </div>
  );
}
