import { daysBefore } from "../shared/time.js";

export interface ScorableUser {
  id: string;
  last_active_at: string | null; // when they last used the API, null if never since it was recorded
}

// The users nightly scoring runs for: those who used the API in the last activeDays days. The rest are counted,
// for the nightly log. Using the API again stamps last_active_at, so they are scored again from the next night.
export function pickActiveUsers(
  users: ScorableUser[],
  activeDays: number,
  now = Date.now(),
): { active: string[]; inactive: number } {
  const since = daysBefore(now, activeDays);
  const active = users
    .filter((user) => user.last_active_at !== null && Date.parse(user.last_active_at) >= since)
    .map((user) => user.id);
  return { active, inactive: users.length - active.length };
}
