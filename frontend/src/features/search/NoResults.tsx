import { Notice } from "../../components/Notice";

const EXAMPLES = ["software roles that use React", "remote data internships", "registered nurse, part-time"];

export function NoResults({ trySearch, clear }: { trySearch: (text: string) => void; clear: () => void }) {
  return (
    <Notice title="Nothing matches that search" text="Try describing it another way, or one of these:">
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
        {EXAMPLES.map((label) => (
          <button key={label} type="button" className="lp-aichip lp-aiex" onClick={() => trySearch(label)}>
            {label}
          </button>
        ))}
      </div>
      <button type="button" className="lp-ghost" onClick={clear}>
        Clear search
      </button>
    </Notice>
  );
}
