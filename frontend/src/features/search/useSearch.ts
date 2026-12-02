import { useCallback, useState, type KeyboardEvent } from "react";

// What's typed in the box, and the keywords the job list is filtered by once Enter or the arrow is pressed.
export function useSearch() {
  const [query, setQueryText] = useState("");
  const [applied, setApplied] = useState("");

  const setQuery = useCallback((value: string) => {
    setQueryText(value);
    if (!value.trim()) setApplied("");
  }, []);

  const runSearch = useCallback(() => setApplied(query.trim()), [query]);

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    runSearch();
  };

  const clear = useCallback(() => {
    setQueryText("");
    setApplied("");
  }, []);

  return { query, setQuery, applied, runSearch, onSearchKey, clear };
}
