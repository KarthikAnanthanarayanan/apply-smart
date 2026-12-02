import { Notice } from "../../components/Notice";

export function NoResults({ applied, clear }: { applied: string; clear: () => void }) {
  return (
    <Notice title="Nothing matches that search" text={`No job titles or companies contain “${applied}”. Try fewer or different words.`}>
      <button type="button" className="lp-ghost" onClick={clear}>
        Clear search
      </button>
    </Notice>
  );
}
