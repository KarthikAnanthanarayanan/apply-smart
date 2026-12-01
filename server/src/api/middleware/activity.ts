const DAY_MS = 24 * 60 * 60_000;
const PRUNE_AT = 10_000; // users remembered before those not seen for a day are forgotten

// Records that a user used the API, at most once a day per user, so nightly scoring knows who is still active. It
// doesn't hold up the request, and a failed write is logged and tried again on the user's next request.
// touch_last_active ignores repeats within a day too, so a restart or a second API process doesn't write more often.
export function activityRecorder(
  touch: (userId: string) => Promise<void>,
  now: () => number = Date.now,
): (userId: string) => void {
  const touchedAt = new Map<string, number>();
  return (userId) => {
    const at = now();
    const last = touchedAt.get(userId);
    if (last !== undefined && at - last < DAY_MS) return;
    if (touchedAt.size >= PRUNE_AT) {
      for (const [id, time] of touchedAt) if (at - time >= DAY_MS) touchedAt.delete(id);
    }
    touchedAt.set(userId, at);
    touch(userId).catch((err) => {
      touchedAt.delete(userId);
      console.error(`Could not record that user ${userId} was active:`, err);
    });
  };
}
