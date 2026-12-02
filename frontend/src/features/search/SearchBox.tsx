import type { KeyboardEvent } from "react";
import { ArrowRight } from "../../components/icons/ArrowRight";
import { SearchIcon } from "../../components/icons/SearchIcon";
import { Sparkles } from "../../components/icons/Sparkles";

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
        AI-powered search: describe the jobs you want, in plain words
      </label>
      <input
        id={id}
        type="search"
        placeholder="What kind of role are you after? Type a word, a sentence or a paragraph"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onSearchKey}
      />
      <span className="lp-powered" role="img" aria-label="Powered by Gemini">
        <span aria-hidden="true">Powered by</span>
        <Sparkles size={16} />
      </span>
      <button type="button" className="lp-ask" aria-label="Search" onClick={runSearch}>
        <ArrowRight />
      </button>
    </div>
  );
}
