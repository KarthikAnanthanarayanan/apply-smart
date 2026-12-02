import type { Chip } from "../../api/jobs";
import { Cross } from "../../components/icons/Cross";

interface Props {
  asked: string;
  reply: string;
  chips: Chip[];
  removeChip: (index: number) => void;
  startOver: () => void;
}

export function SearchReply({ asked, reply, chips, removeChip, startOver }: Props) {
  return (
    <div className="lp-reply" role="status" aria-live="polite">
      <p className="lp-reply-you">“{asked}”</p>
      <p className="lp-reply-me">{reply}</p>
      <div className="lp-aichips" role="group" aria-label="What I searched for">
        <span className="lp-aichips-label">Searching for</span>
        {chips.map((chip, i) => (
          <button
            key={`${chip.param}-${chip.value}`}
            type="button"
            className="lp-aichip"
            onClick={() => removeChip(i)}
            aria-label={`Remove ${chip.label} from your search`}
          >
            {chip.label}
            <Cross size={12} strokeWidth={2.6} />
          </button>
        ))}
        <button type="button" className="lp-aiclear" onClick={startOver}>
          Start over
        </button>
      </div>
    </div>
  );
}
