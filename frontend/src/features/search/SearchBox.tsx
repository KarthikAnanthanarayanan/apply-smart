import type { KeyboardEvent } from "react";
import { ArrowRight } from "../../components/icons/ArrowRight";
import { SearchIcon } from "../../components/icons/SearchIcon";

interface Props {
  id: string;
  hero: boolean;
  query: string;
  onQuery: (value: string) => void;
  onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  runSearch: () => void;
}

export function SearchBox({ id, hero, query, onQuery, onSearchKey, runSearch }: Props) {
  return (
    <div className={`lp-search ${hero ? "lp-search-hero" : "lp-search-big"}`}>
      <SearchIcon size={20} strokeWidth={2.2} slate />
      <label htmlFor={id} className="lp-sr">
        Search jobs by title or company
      </label>
      <input
        id={id}
        type="search"
        placeholder="Search by job title or company"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onSearchKey}
      />
      <button type="button" className="lp-ask" aria-label="Search" onClick={runSearch}>
        <ArrowRight />
      </button>
    </div>
  );
}
