import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { errorMessage } from "../../api/client";
import { setApplied, type Match, type MatchCounts, type MatchView } from "../../api/matches";
import type { ToastAction } from "../../lib/useToast";
import { stillMotion, wait } from "../../lib/motion";
import type { ListState } from "../feed/useJobList";

export const LEAVE_MS = 420;

interface Options {
  token: string | null;
  view: MatchView;
  list: ListState;
  setList: Dispatch<SetStateAction<ListState>>;
  showToast: (text: string, action?: ToastAction | null) => void;
}

function moveCount(counts: MatchCounts | null, to: MatchView): MatchCounts | null {
  if (!counts) return counts;
  const from: MatchView = to === "applied" ? "open" : "applied";
  return { ...counts, [from]: Math.max(0, counts[from] - 1), [to]: counts[to] + 1 };
}

function withoutItem(l: ListState, key: string, jobId: string, to: MatchView): ListState {
  const items = l.key === key ? l.items.filter((item) => item.jobId !== jobId) : l.items;
  return { ...l, items, counts: moveCount(l.counts, to) };
}

// Puts the match back in the list it came from; if the other view is on screen by now, it leaves that one.
function withItem(l: ListState, key: string, match: Match, index: number, to: MatchView): ListState {
  const rest = l.items.filter((item) => item.jobId !== match.jobId);
  const items = l.key === key ? [...rest.slice(0, index), match, ...rest.slice(index)] : rest;
  return { ...l, items, counts: moveCount(l.counts, to) };
}

function focusTab(view: MatchView) {
  document.getElementById(`lp-tab-${view}`)?.focus();
}

// Moves a match between the user's matches and their Applied list straight away: the card leaves, the counts move,
// and the request runs behind it. A failed request puts the card back where it was and says why.
export function useApplied({ token, view, list, setList, showToast }: Options) {
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const listRef = useRef(list);
  listRef.current = list;
  const place = (match: Match) => {
    const l = listRef.current;
    return {
      index: Math.max(
        0,
        l.items.findIndex((item) => item.jobId === match.jobId),
      ),
      listKey: l.key,
    };
  };

  const move = useCallback(
    async (match: Match, index: number, listKey: string, to: MatchView) => {
      if (!token) return;
      const from: MatchView = to === "applied" ? "open" : "applied";
      const hadFocus = !!document.activeElement?.closest(`[data-id="${CSS.escape(match.jobId)}"]`);
      const saving = setApplied(token, match.jobId, to === "applied");
      setLeaving((s) => new Set(s).add(match.jobId));
      if (!stillMotion()) await wait(LEAVE_MS);
      setList((l) => withoutItem(l, listKey, match.jobId, to));
      setLeaving((s) => {
        const next = new Set(s);
        next.delete(match.jobId);
        return next;
      });
      if (hadFocus) focusTab(from);
      try {
        const appliedAt = await saving;
        return appliedAt;
      } catch (err) {
        setList((l) => withItem(l, listKey, match, index, from));
        showToast(`We couldn’t move that role: ${errorMessage(err)}`);
        return undefined;
      }
    },
    [token, setList, showToast],
  );

  const undo = useCallback(
    async (match: Match, index: number, listKey: string, back: MatchView) => {
      if (!token) return;
      const restored = { ...match, appliedAt: back === "open" ? null : match.appliedAt };
      setList((l) => withItem(l, listKey, restored, index, back));
      try {
        await setApplied(token, match.jobId, back === "applied");
      } catch (err) {
        setList((l) => withoutItem(l, listKey, match.jobId, back === "open" ? "applied" : "open"));
        showToast(`We couldn’t undo that: ${errorMessage(err)}`);
      }
    },
    [token, setList, showToast],
  );

  // Apply was clicked on one of the user's matches: the employer's page opens and the match moves to Applied.
  const markApplied = useCallback(
    async (match: Match) => {
      if (view !== "open" || leaving.has(match.jobId)) return;
      const { index, listKey } = place(match);
      const appliedAt = await move(match, index, listKey, "applied");
      if (appliedAt === undefined) return;
      const saved = { ...match, appliedAt };
      showToast("Moved to Applied", { label: "Undo", run: () => void undo(saved, index, listKey, "open") });
    },
    [view, leaving, move, undo, showToast],
  );

  const moveBack = useCallback(
    async (match: Match) => {
      if (view !== "applied" || leaving.has(match.jobId)) return;
      const { index, listKey } = place(match);
      const result = await move(match, index, listKey, "open");
      if (result === undefined) return;
      showToast("Moved back to your matches", { label: "Undo", run: () => void undo(match, index, listKey, "applied") });
    },
    [view, leaving, move, undo, showToast],
  );

  return { leaving, markApplied, moveBack };
}
