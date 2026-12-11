import { useCallback, useRef, useState, type MouseEvent } from "react";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { stillMotion, wait } from "../../lib/motion";
import { saveVisitorClick } from "../../lib/visitorClicks";
import { canAnimate, cardOf, closeUp, flyFromTab, flyToTab } from "./flyToTab";
import { isMatch, type Tab, type useJobList } from "./useJobList";

type Saved = { ok: true } | { ok: false; error: string };

// "Opened Acme’s careers page": where Apply went, without naming any job site.
export function openedText(job: Job): string {
  if (job.listing) return "Opened the job listing";
  const company = job.company?.trim();
  return company ? `Opened ${company}’s careers page` : "Opened the job’s page";
}

const now = () => new Date().toISOString();

// Apply opens the job's page in a new tab (the link does that) and moves the job to Applied. This page stays open
// behind that tab, so the card's flight into the Applied tab waits until the user is looking at this page again; a Cmd,
// Ctrl or middle click opens the tab behind it and the card flies straight away. Move back returns it, and Undo takes
// Apply back.
//
// Every move shows at once; its request runs behind it. Requests for one job go one after another, in the order they
// were made. When one fails and nothing has moved the job since, the job goes back where it was (its card glides back)
// and the toast says why.
export function useClicked({
  token,
  tab,
  lists,
  showToast,
  onGone,
}: {
  token: string | null; // signed in with a confirmed profile: Applied is applied_at on the user's matches
  tab: Tab;
  lists: Pick<ReturnType<typeof useJobList>, "remove" | "insert" | "moveCount">;
  showToast: (text: string, action?: { label: string; run: () => void } | null) => void;
  onGone: (jobId: string, gone: boolean) => void; // a job left or came back, for lists kept outside useJobList
}) {
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const moving = useRef(new Set<string>()); // flying, or waiting for the user to come back before it flies
  const versions = useRef(new Map<string, number>()); // each job's latest move
  const queues = useRef(new Map<string, Promise<Saved>>()); // each job's requests, in order
  const { remove, insert, moveCount } = lists;

  const nextVersion = (jobId: string) => {
    const version = (versions.current.get(jobId) ?? 0) + 1;
    versions.current.set(jobId, version);
    return version;
  };
  const isLatest = (jobId: string, version: number) => versions.current.get(jobId) === version;

  const save = useCallback(
    (job: Job | Match, applied: boolean): Promise<Saved> => {
      if (!token) {
        saveVisitorClick(job, applied ? now() : null);
        return Promise.resolve({ ok: true });
      }
      const before = queues.current.get(job.jobId) ?? Promise.resolve<Saved>({ ok: true });
      const queued = before
        .then(() => request(`/matches/${encodeURIComponent(job.jobId)}/applied`, { method: applied ? "POST" : "DELETE", token }))
        .then(
          (): Saved => ({ ok: true }),
          (err: unknown): Saved => ({ ok: false, error: errorMessage(err) }),
        );
      queues.current.set(job.jobId, queued);
      void queued.then(() => {
        if (queues.current.get(job.jobId) === queued) queues.current.delete(job.jobId);
      });
      return queued;
    },
    [token],
  );

  const move = useCallback(
    (job: Job | Match, from: Tab, to: Tab, appliedAt?: string) => {
      remove(from, job.jobId);
      insert(to, job, appliedAt);
      moveCount(from, to, job);
      goneRef.current(job.jobId, to === "clicked");
    },
    [remove, insert, moveCount],
  );

  // A request failed: the job goes from the tab it was moved to (went) back to the one it came from (back), unless it
  // has been moved again since. A card on screen flies to its old tab; a card coming back glides in from where it went.
  const rollBack = useCallback(
    async (job: Job | Match, version: number, error: string, went: Tab, back: Tab, appliedAt?: string) => {
      if (!isLatest(job.jobId, version)) return;
      showToast(error);
      const shown = cardOf(job.jobId);
      if (shown) {
        moving.current.add(job.jobId);
        await flyToTab(shown, back);
        moving.current.delete(job.jobId);
        if (!isLatest(job.jobId, version)) {
          shown.style.visibility = "";
          return;
        }
      }
      closeUp(() => move(job, went, back, appliedAt));
      const returned = shown ? null : cardOf(job.jobId);
      if (returned) flyFromTab(returned, went);
    },
    [move, showToast],
  );

  // Undo, from Apply's toast: the job returns to the tab it left, gliding back in.
  const undo = useCallback(
    async (job: Job | Match, from: Tab, appliedAt: string) => {
      const version = nextVersion(job.jobId);
      const saving = save(job, false);
      closeUp(() => move(job, "clicked", from));
      const card = cardOf(job.jobId);
      if (card) flyFromTab(card, "clicked");
      const saved = await saving;
      if (!saved.ok) await rollBack(job, version, saved.error, from, "clicked", appliedAt);
    },
    [save, move, rollBack],
  );

  const toApplied = useCallback(
    async (job: Job | Match, card: HTMLElement | null) => {
      const from: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(job.jobId);
      const appliedAt = now();
      moving.current.add(job.jobId);
      const saving = save(job, true);
      // Once the user can see this page: at once when Apply's tab opened behind it (a Cmd, Ctrl or middle click), or a beat
      // after they come back to it when the browser moved them to that tab, as it does for any link a page opens.
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          if (document.visibilityState !== "hidden") {
            resolve();
            return;
          }
          const onVisible = () => {
            if (document.visibilityState === "hidden") return;
            document.removeEventListener("visibilitychange", onVisible);
            setTimeout(resolve, 350); // a beat after the user comes back, so the motion isn't missed
          };
          document.addEventListener("visibilitychange", onVisible);
        }, 150); // long enough for the browser to have moved to a tab Apply opened
      });
      if (card) await flyToTab(card, "clicked");
      moving.current.delete(job.jobId);
      closeUp(() => move(job, from, "clicked", appliedAt));
      // The count on the Applied tab bumps.
      const count = document.querySelector('.tabs [data-tab="clicked"] .tab-n');
      if (canAnimate(count))
        count.animate([{ transform: "scale(1)" }, { transform: "scale(1.45)" }, { transform: "scale(1)" }], {
          duration: 520,
          easing: "cubic-bezier(.34,1.56,.64,1)",
        });
      showToast(`${openedText(job)}. Saved to Applied.`, { label: "Undo", run: () => void undo(job, from, appliedAt) });
      const saved = await saving;
      if (!saved.ok) await rollBack(job, version, saved.error, "clicked", from);
    },
    [save, move, showToast, undo, rollBack],
  );

  // Runs in Apply's click (or middle click): the link opens the job's page whatever happens here. On Applied it only
  // opens the page again.
  const apply = useCallback(
    (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => {
      if (tab === "clicked") {
        showToast(`${openedText(job)} again.`);
        return;
      }
      if (leaving.has(job.jobId) || moving.current.has(job.jobId)) return;
      void toApplied(job, event.currentTarget.closest<HTMLElement>("article.job"));
    },
    [tab, leaving, toApplied, showToast],
  );

  // Move back: the card slides out of Applied and the job is back in its tab straight away.
  const moveBack = useCallback(
    async (job: Job | Match, appliedAt: string | null) => {
      if (tab !== "clicked" || leaving.has(job.jobId) || moving.current.has(job.jobId)) return;
      const to: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(job.jobId);
      const saving = save(job, false);
      setLeaving((s) => new Set(s).add(job.jobId));
      if (!stillMotion()) await wait(200);
      setLeaving((s) => {
        const next = new Set(s);
        next.delete(job.jobId);
        return next;
      });
      closeUp(() => move(job, "clicked", to));
      showToast("Moved back to your jobs.");
      const saved = await saving;
      if (!saved.ok) await rollBack(job, version, saved.error, to, "clicked", appliedAt ?? now());
    },
    [tab, leaving, save, move, showToast, rollBack],
  );

  return { leaving, apply, moveBack };
}
