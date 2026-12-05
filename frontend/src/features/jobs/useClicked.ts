import { useCallback, useRef, useState, type MouseEvent } from "react";
import { errorMessage } from "../../api/client";
import type { Job } from "../../api/jobs";
import { setApplied, type Match } from "../../api/matches";
import { stillMotion, wait } from "../../lib/motion";
import type { ToastAction } from "../../lib/useToast";
import { removeVisitorClick, saveVisitorClick } from "../../lib/visitorClicks";
import { bumpTab, closeUp, flyToTab, whenBack } from "./flyToTab";
import { isMatch, type JobLists, type Tab } from "./useJobList";

const LEAVE_MS = 200;

interface Options {
  token: string | null; // signed in with a confirmed profile: Applied is applied_at on the user's matches
  tab: Tab;
  lists: Pick<JobLists, "remove" | "insert" | "moveCount">;
  showToast: (text: string, action?: ToastAction | null) => void;
  onGone: (jobId: string, gone: boolean) => void; // a job left or came back, for lists kept outside useJobList
}

// "Opened Acme’s careers page": where Apply went, without naming any job site.
export function openedText(job: Job): string {
  if (job.listing) return "Opened the job listing";
  const company = job.company?.trim();
  return company ? `Opened ${company}’s careers page` : "Opened the job’s page";
}

// Apply opens the job's page in a new tab (the link does that) and moves the job to Applied, saved at once. This page
// stays open behind that tab, so the card's flight into the Applied tab waits until the user is looking at this page
// again; a Cmd, Ctrl or middle click opens the tab behind it and the card flies straight away. Move back returns it.
// Undo, or a failed save, puts it back.
export function useClicked({ token, tab, lists, showToast, onGone }: Options) {
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const moving = useRef(new Set<string>()); // applied to, waiting for the user to come back before the card flies
  const { remove, insert, moveCount } = lists;

  const save = useCallback(
    async (job: Job | Match, applied: boolean): Promise<string | null | false> => {
      if (!token) {
        const at = new Date().toISOString();
        if (applied) saveVisitorClick(job, at);
        else removeVisitorClick(job.jobId);
        return applied ? at : null;
      }
      try {
        return await setApplied(token, job.jobId, applied);
      } catch (err) {
        showToast(`We couldn’t move that job: ${errorMessage(err)}`);
        return false;
      }
    },
    [token, showToast],
  );

  const move = useCallback(
    (job: Job | Match, from: Tab, to: Tab, appliedAt?: string) => {
      remove(from, job.jobId);
      insert(to, job, appliedAt);
      moveCount(from, to);
      goneRef.current(job.jobId, to === "clicked");
    },
    [remove, insert, moveCount],
  );

  const toApplied = useCallback(
    async (job: Job | Match, card: HTMLElement | null) => {
      const from: Tab = isMatch(job) ? "yours" : "more";
      moving.current.add(job.jobId);
      const saving = save(job, true);
      await whenBack();
      if (card) await flyToTab(card, "clicked");
      const saved = await saving;
      moving.current.delete(job.jobId);
      if (saved === false) {
        if (card) card.style.visibility = "";
        return;
      }
      const appliedAt = saved ?? new Date().toISOString();
      closeUp(() => move(job, from, "clicked", appliedAt));
      bumpTab("clicked");
      showToast(`${openedText(job)}. Saved to Applied.`, {
        label: "Undo",
        run: () => {
          closeUp(() => move(job, "clicked", from));
          void save(job, false);
        },
      });
    },
    [save, move, showToast],
  );

  // Runs in Apply's click (or middle click): the link opens the job's page whatever happens here. On Applied it only
  // opens the page again; a job not scored for a signed-in user (no match to mark) only opens its page.
  const apply = useCallback(
    (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => {
      if (tab === "clicked") {
        showToast(`${openedText(job)} again.`);
        return;
      }
      if ((token && !isMatch(job)) || leaving.has(job.jobId) || moving.current.has(job.jobId)) return;
      void toApplied(job, event.currentTarget.closest<HTMLElement>("article.job"));
    },
    [tab, token, leaving, toApplied, showToast],
  );

  const moveBack = useCallback(
    async (job: Job | Match) => {
      if (tab !== "clicked" || leaving.has(job.jobId)) return;
      const to: Tab = isMatch(job) ? "yours" : "more";
      setLeaving((s) => new Set(s).add(job.jobId));
      const [saved] = await Promise.all([save(job, false), stillMotion() ? null : wait(LEAVE_MS)]);
      setLeaving((s) => {
        const next = new Set(s);
        next.delete(job.jobId);
        return next;
      });
      if (saved === false) return;
      closeUp(() => move(job, "clicked", to));
      showToast("Moved back to your jobs.");
    },
    [tab, leaving, save, move, showToast],
  );

  return { leaving, apply, moveBack };
}
