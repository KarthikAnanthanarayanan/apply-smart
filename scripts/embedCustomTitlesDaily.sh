#!/bin/zsh
# One-off: runs the custom-title backfill once per Gemini quota day until nothing is left. After the first day it puts
# the old Gemini key back (server/.env.backup), as the new key was for that night only.
#   nohup caffeinate -is scripts/embedCustomTitlesDaily.sh >> server/logs/embed-custom-titles.log 2>&1 &
cd "${0:A:h}/../server" || exit 1
day=1
while true; do
  echo "=== day $day"
  out=$(npm run -s titles:embed-all 2>&1)
  echo "$out"
  if [[ $day -eq 1 && -f .env.backup ]]; then
    mv .env.backup .env && echo "$(date -u +%FT%TZ) restored the old Gemini key"
  fi
  [[ "$out" == *"remaining 0 of"* ]] && { echo "=== done"; break; }
  # Ten minutes past the next midnight Pacific, when Gemini's daily quota and the background budget reset.
  wait=$(node -e '
    const now = Date.now();
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "numeric", minute: "numeric" });
    for (let t = now + 60000; ; t += 60000) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
      if (p.hour === 0 && p.minute === 0) { console.log(Math.ceil((t - now) / 1000) + 600); break; }
    }')
  echo "$(date -u +%FT%TZ) sleeping ${wait}s"
  sleep "$wait"
  day=$((day + 1))
done
