import { useCallback, useState, type KeyboardEvent } from "react";
import { errorMessage } from "../../api/client";
import { searchJobs, type Chip } from "../../api/jobs";

export function useSearch(showError: (text: string) => void) {
  const [query, setQuery] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState("");

  const runSearch = async (text?: string) => {
    const words = (text ?? query).trim();
    if (!words) return;
    setAsked(words);
    setQuery("");
    setBusy(true);
    try {
      const result = await searchJobs(words);
      setChips(result.chips);
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void runSearch();
  };

  const forget = useCallback(() => {
    setChips([]);
    setAsked("");
  }, []);

  const clear = useCallback(() => {
    setQuery("");
    forget();
  }, [forget]);

  const removeChip = (index: number) => setChips((current) => current.filter((_, i) => i !== index));

  return { query, setQuery, chips, busy, asked, runSearch, onSearchKey, clear, forget, removeChip };
}
