import { useCallback, useRef, useState, type Dispatch, type MouseEvent, type SetStateAction } from "react";
import { errorMessage } from "../../api/client";
import type { Job } from "../../api/jobs";
import { setApplied, type Match, type MatchCounts } from "../../api/matches";
import { stillMotion, wait } from "../../lib/motion";
import type { ToastAction } from "../../lib/useToast";
import { removeVisitorClick, saveVisitorClick } from "../../lib/visitorClicks";
import { closeGap, flyToTab, whenBack } from "./flyToTab";
import type { ListState, Tab } from "./useJobList";

const LEAVE_MS = 200;

interface Options {
  token: string | null; // signed in with a confirmed profile: Applied is applied_at on the user's matches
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

// Apply opens the job's page in a new tab (the link does that) and moves the job to Applied, saved at once. This page
// stays open behind that tab: no page can open a tab behind itself (browsers refuse, against pop-unders), so the card's
// flight into the Applied tab waits until the user is looking at this page again; a Cmd, Ctrl or middle click opens
// the tab behind it and the card flies straight away. Move back returns it. Undo, or a failed save, puts it back.
export function useClicked({ token, tab, list, setList, showToast, onGone }: Options) {
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const moving = useRef(new Set<string>()); // applied to, waiting for the user to come back before the card flies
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

  // Takes the card out of the list it's in, sliding first, or flying into the tab it goes to when card is its element;
  // returns where it was, to put it back.
  const takeOut = useCallback(
    async (job: Job | Match, from: keyof MatchCounts, to: keyof MatchCounts, card: HTMLElement | null = null) => {
      const { key, items } = listRef.current;
      const index = Math.max(
        0,
        items.findIndex((item) => item.jobId === job.jobId),
      );
      setLeaving((s) => new Set(s).add(job.jobId));
      if (card && !stillMotion()) {
        flyToTab(card, "clicked");
        card.style.visibility = "hidden";
        await closeGap(card);
      } else if (!stillMotion()) await wait(LEAVE_MS);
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

  const toApplied = useCallback(
    async (job: Job | Match, card: HTMLElement | null) => {
      const from = tabOf(job);
      moving.current.add(job.jobId);
      const saving = save(job, true);
      await whenBack();
      const at = await takeOut(job, from, "applied", card);
      moving.current.delete(job.jobId);
      if (!(await saving)) {
        putBack(job, at, "applied", from);
        return;
      }
      showToast("Moved to Applied.", {
        label: "Undo",
        run: () => {
          putBack(job, at, "applied", from);
          void save(job, false);
        },
      });
    },
    [save, takeOut, putBack, showToast],
  );

  // Runs in Apply's click (or middle click): the link opens the job's page whatever happens here.
  const apply = useCallback(
    (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => {
      // On Applied, and for a job not graded for a signed-in user (no match to mark), Apply only opens the job's page.
      if (tab === "clicked" || (token && !("matchScore" in job)) || leaving.has(job.jobId) || moving.current.has(job.jobId)) return;
      void toApplied(job, event.currentTarget.closest<HTMLElement>("article.job"));
    },
    [tab, token, leaving, toApplied],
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
