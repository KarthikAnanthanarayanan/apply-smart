# Matching calibration: working state

Re-read this after any context compaction. It records where the calibration of the match formula stands, so work
can resume without redoing anything. Last updated 2026-12-04 (start of the "finish the matching" brief, rounds 3-10).

## The formula being implemented (brief of 2026-12-04)

Per wanted role r:

- `best[r]` = highest title similarity (cosine, `task: sentence similarity` embeddings) between role r and any open
  job title.
- `cutoff[r] = max(best[r] - MARGIN, FLOOR)`, used for shortlisting only.
- `titleFit = max over roles of clamp((title - FLOOR) / (best[r] - FLOOR), 0, 1)`. Step rule: when
  `best[r] - FLOOR < 0.01`, a title at or above FLOOR gets 1, below gets 0.

Resume fit (profile embedded as a retrieval query, ads as retrieval documents):

- `low` = the person's 10th percentile resume similarity across all open ads; `high` = mean of their top 10.
- `resumeFit = clamp((resume - low) / (high - low), 0, 1)`; `high - low < 0.005` gives 0.5.
- No ad: `resumeFit = 0.4 + 0.2 * titleFit`.

Seniority from title words (feeds the existing level adjustment): Senior, Lead, Leading Hand, Principal, Head of,
Manager, Director or Supervisor mean at least one level above entry unless the ad states a lower level; "Assistant
Manager" follows the label rules (junior-mid). Graduate, Junior, Intern, Trainee and Apprentice mean entry.

Score: `5 + 93 * (W_TITLE * titleFit + W_RESUME * resumeFit)` (W_TITLE = 1 - W_RESUME), plus the level adjustment
(fits +5, one above -10, two or more above -25, below 0); a capped job (credential 40, window 35, citizenship 35)
scores `cap * (uncapped / 98)`; clamp 5-98; round.

Shortlist: title >= cutoff[r] for any role, plus the top RESUME_PCT% of the person's ads by resume similarity (at
most TOP_N), then the minimum-250 fill: the next-best open jobs by score, ads first, no-ad jobs only when needed.
Several roles: union, and titleFit is the best across roles.

Yours must show every shortlisted job (250+), sorted by score, fill jobs at the bottom.

## Settings so far

Round 2 best (previous formula, version A with median as `low`): MARGIN 0.1, FLOOR 0.8, W_RESUME 0.6, RESUME_PCT 1,
TOP_N 50. It passed 9 of 15 checks on VALIDATE. Rounds 3-10 retune under the new formula.

## Labels (frozen)

`server/src/test-resumes/calibration/labels.json`: 9 profiles, 1,019 jobs, split 50/25/25 per profile and label
(seeded). Rules v4 are stored in the file. Blind relabel of 15%: 148/152 agree (97.4%). Profiles in
`profiles.json`: cs_student, data_analyst, graduate_nurse, electrician, accountant, marketing_coordinator, two_roles,
sonographer, three_roles (Data / Business / Product Analyst, junior).

29 label changes are logged in `labels.json` under `changes`, each with a reason, all checked against the full ad
(the labellers saw the first 900 characters). Mostly years-asked or clearance requirements found deeper in the ad.

## Check readings (kept)

- Q2 rare role: a profile with fewer than 10 non-BAD jobs in total passes if every non-BAD job ranks above every BAD.
- Q3: K = min(20, GOOD in the split); a profile with fewer than 20 GOOD in total passes if every GOOD ranks above
  every BAD. The literal top 20 is reported too.
- Q7: fails when 2 or more GOOD jobs in a profile are not shortlisted.
- Q9: each role has at least one job in the top 20, and no GOOD job of one role sits outside the top 20 while a
  non-GOOD job of another role is inside.
- D4: medians over every labelled job of the split that is shortlisted.
- Rankings are always the profile's real ranking of its whole shortlist, judged by the split's labelled jobs.

## Known blind spots found in round 2

- Title similarity ignores trade and seniority: "Leading Hand Boilermaker" is 0.915 to "Leading Hand Electrician";
  "Marketing Manager" is 0.936 to "Marketing Coordinator".
- The student's profile embedding sits near student programs ("Teach Kids Coding").
- Exact "Business Analyst" titles whose ads are finance work rank above real data analyst jobs.

## Scratch (session scratchpad, not durable)

`sim2.py` (numpy formula), `calib2.py` (checks), `features-*.json` (per-profile title/resume similarities, level
adjustments and caps exported from the local database), `personas-users.json` (local test users per persona).

## Next steps

1. Implement the formula above in `server/src/matching/shortlist.ts` and `matchFormula.ts`, with unit tests L1-L5.
2. Make sure nothing trims Yours below the full shortlist.
3. Rounds 3-10 on TUNE with the pair-order objective; checks on VALIDATE; final TEST once.
4. `npm run calibrate:check` re-runs every check from the real code path.
5. Verify locally, copy to prod, push, message the waiting sessions.
