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

## Round 3 (2026-12-04): stopped on Q1

Done:
- Title-word seniority in `server/src/jobs/ingest/jobFacts.ts` (uncommitted, tests not yet updated): a title's level
  stands unless the ad states a lower one (years asked cap at senior, so never below lead/exec); a manager title with
  no level word is the ad's level, mid without one. Moves 1,383 unlevelled managers to mid, 145 senior to mid, 64 lead
  to mid, 8 senior and 5 lead to entry, 7 exec to mid.
- Simulator of the brief's exact formula (`sim3.py`) and checks (`calib3.py`), pair-order objective: share of
  GOOD-BAD and GOOD-OKAY pairs with the GOOD ranked higher; off the shortlist ranks below everything, two jobs off it
  or two with the same score tie (half); a wrong pair whose GOOD is missed costs twice.

Result: Q1 (must pass) fails for the electrician at every setting on TUNE (best electrician-only 0.256 vs old
0.186; jointly tuned 0.32). On VALIDATE at 0.1/0.8/0.4/2/250 it also fails for cs_student (0.478 vs 0.026, one
GOOD of 4 missed: "AI/ML Full Stack Engineer", Accenture, title 0.86 below the 0.9 cutoff) and graduate_nurse
(0.314 vs 0.295).

Cause: titleFit divides by each role's own best title. "Leading Hand Electrician"'s best open title is a bare
"Leading Hand" (0.944), so every leading hand in another trade (boilermaker, quarry, waste, driver; all correctly
BAD) gets a titleFit of 0.6-1.0, above real electrician jobs whose titles are slightly off ("Maintenance
Electrician" 0.941 -> 0.61, "Underground Electrician" 0.911 -> 0.40). The old formula ranks by raw similarity and
saturates at 100, so those electricians sat at the top.

Variants measured (TUNE, electrician loss at the jointly best setting / electrician-only best, old 0.186):
- as specified (per-role best): 0.32 / 0.256
- one denominator, the person's best role: 0.27 / 0.200
- raw similarity, (title - FLOOR) / (1 - FLOOR): 0.28 / 0.200

## Scratch (session scratchpad, not durable)

`sim3.py` (numpy formula, OPT title_norm role/person/raw), `calib3.py` (checks), `tune4.py` (Q1-constrained tuning), `features-*.json` (per-profile title/resume similarities, level
adjustments and caps exported from the local database), `personas-users.json` (local test users per persona).

## v1 (2026-12-04): the user chose option 1, built and verified locally

- titleFit uses one denominator per person: the best of every role's best title (`best_any`), not each role's own.
- Q1 reads: beats the old formula overall on TEST. Every other check is report-only.
- Final settings (the defaults in `matchFormula.ts` and the local `match_formula` row): margin 0.1, floor 0.8,
  weights 0.6 title / 0.4 resume, resume route 2% up to 250, minShortlist 250, level +5 / -10 / -25, caps 40 / 35 / 35.
- Pair loss (lower is better), the real code path (`npm run calibrate:check`, recorded in `baseline.json`):
  TUNE 0.166 vs old 0.265, VALIDATE 0.330 vs 0.343, TEST 0.257 vs 0.281. TEST GOOD>BAD 95.4% vs 93.8%, GOOD>OKAY
  83.0% vs 78.1%. The old formula on today's facts (title-word seniority) scores TEST 0.254: most of the gain is the
  seniority facts, not the formula.
- Known blind spots: the electrician's other-trade Leading Hand titles rank above "Maintenance Electrician" (0.941)
  and "Underground Electrician" (0.911); the CS student misses "AI/ML Full Stack Engineer" (title 0.86, below the 0.9
  cutoff) and has only 4 GOOD jobs in VALIDATE.
- Local check: 931 server and 67 frontend tests pass, typecheck and Prettier clean; a scoring run 73-122 ms median vs
  950-1,626 ms before; the cs_student persona's Yours lists 435, sorted 96 down to 5.

## Matching v2 (brief of 2026-12-04): a learned logistic regression, after v1 ships

Features: role_match (max over roles of similarity to the job title with stage and seniority words removed),
role_match_gap (minus the person's best), fit_z (resume similarity standardised per person over ads; 0 with no ad),
has_ad, level_gap one-hot (<= -1, 0, +1, >= +2, unknown). L2 logistic regression fitted on TUNE (GOOD 1, BAD 0; OKAY
excluded vs weight 0.5), strength chosen on VALIDATE, optional role_match x level_gap. score = round(100p), 1-99, caps
after. Yours: every open job scored, at least 250. Weights in the `match_formula` row, scored in SQL. Ship only if
better than v1 on TEST (one look); otherwise keep v1 and say why. `npm run matching:retrain` refits from labels and
user signals (Apply 1; Undo isn't recorded, so no 0s from users yet).

The "small follow-up" (strip title words, tune the +5, entry-level check) is folded into v2.

## Next steps

1. Prod: back up, copy job-side rows and the `match_formula` row, re-embed real users' profiles, remove what's gone,
   rescore everyone, verify.
2. Push v1 to main, message the waiting sessions.
3. Matching v2 as above.
