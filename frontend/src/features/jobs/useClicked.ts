import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { errorMessage } from "../../api/client";
import type { Job } from "../../api/jobs";
import { setApplied, type Match, type MatchCounts } from "../../api/matches";
import { stillMotion, wait } from "../../lib/motion";
import type { ToastAction } from "../../lib/useToast";
import { removeVisitorClick, saveVisitorClick } from "../../lib/visitorClicks";
import type { ListState, Tab } from "./useJobList";

const LEAVE_MS = 200;

interface Options {
  token: string | null; // signed in with a confirmed profile: Clicked is applied_at on the user's matches
  tab: Tab;
  list: ListState;
  setList: Dispatch<SetStateAction<ListState>>;
  showToast: (text: string, action?: ToastAction | null) => void;
  onGone: (jobId: string, gone: boolean) => void; // a job left or came back, for lists kept outside ListState
}

function tabOf(job: Job | Match): "yours" | "more" {
  return "matchScore" in job ? "yours" : "more";
}

function moveCount(counts: MatchCounts | null, from: keyof MatchCounts, to: keyof MatchCounts): MatchCounts | null {
  if (!counts) return counts;
  return { ...counts, [from]: Math.max(0, counts[from] - 1), [to]: counts[to] + 1 };
}

// Apply opens the employer's page (the link does that) and moves the job to Clicked; Move back returns it. The card
// slides out straight away and the change is saved behind it; Undo, or a failed save, puts it back where it was.
export function useClicked({ token, tab, list, setList, showToast, onGone }: Options) {
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const listRef = useRef(list);
  listRef.current = list;

  const save = useCallback(
    async (job: Job | Match, clicked: boolean): Promise<boolean> => {
      if (!token) {
        if (clicked) saveVisitorClick(job);
        else removeVisitorClick(job.jobId);
        return true;
      }
      try {
        await setApplied(token, job.jobId, clicked);
        return true;
      } catch (err) {
        showToast(`We couldn’t move that job: ${errorMessage(err)}`);
        return false;
      }
    },
    [token, showToast],
  );

  // Takes the card out of the list it's in, sliding first; returns where it was, to put it back.
  const takeOut = useCallback(
    async (job: Job | Match, from: keyof MatchCounts, to: keyof MatchCounts) => {
      const { key, items } = listRef.current;
      const index = Math.max(
        0,
        items.findIndex((item) => item.jobId === job.jobId),
      );
      setLeaving((s) => new Set(s).add(job.jobId));
      if (!stillMotion()) await wait(LEAVE_MS);
      setList((l) => ({
        ...l,
        items: l.key === key ? l.items.filter((item) => item.jobId !== job.jobId) : l.items,
        counts: moveCount(l.counts, from, to),
      }));
      goneRef.current(job.jobId, true);
      setLeaving((s) => {
        const next = new Set(s);
        next.delete(job.jobId);
        return next;
      });
      return { key, index };
    },
    [setList],
  );

  const putBack = useCallback(
    (job: Job | Match, at: { key: string; index: number }, from: keyof MatchCounts, to: keyof MatchCounts, clickedAt?: string) => {
      goneRef.current(job.jobId, false);
      setList((l) => {
        if (l.key !== at.key) return { ...l, counts: moveCount(l.counts, from, to) };
        const rest = l.items.filter((item) => item.jobId !== job.jobId);
        const clicked = { ...l.clickedAt };
        if (clickedAt) clicked[job.jobId] = clickedAt;
        return {
          ...l,
          items: [...rest.slice(0, at.index), job, ...rest.slice(at.index)],
          clickedAt: clicked,
          counts: moveCount(l.counts, from, to),
        };
      });
    },
    [setList],
  );

  const apply = useCallback(
    async (job: Job | Match) => {
      if (tab === "clicked" || leaving.has(job.jobId)) return;
      // A job not graded for a signed-in user has no match to mark: the link opens the employer's page and that's all.
      if (token && !("matchScore" in job)) return;
      const from = tabOf(job);
      const saving = save(job, true);
      const at = await takeOut(job, from, "applied");
      if (!(await saving)) {
        putBack(job, at, "applied", from);
        return;
      }
      const company = job.company ? `${job.company}’s` : "the employer’s";
      showToast(`Opened ${company} careers page. Saved to Clicked.`, {
        label: "Undo",
        run: () => {
          putBack(job, at, "applied", from);
          void save(job, false);
        },
      });
    },
    [tab, leaving, token, save, takeOut, putBack, showToast],
  );

  const moveBack = useCallback(
    async (job: Job | Match) => {
      if (tab !== "clicked" || leaving.has(job.jobId)) return;
      const to = tabOf(job);
      const clickedAt = listRef.current.clickedAt[job.jobId];
      const saving = save(job, false);
      const at = await takeOut(job, "applied", to);
      if (!(await saving)) {
        putBack(job, at, to, "applied", clickedAt);
        return;
      }
      showToast("Moved back to your jobs.");
    },
    [tab, leaving, save, takeOut, putBack, showToast],
  );

  return { leaving, apply, moveBack };
}
