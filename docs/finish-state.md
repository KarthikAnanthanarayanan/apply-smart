# Finish state (resume here after a compaction)

The brief: finish Apply Smart (steps 1-9 below). The design source of truth is `docs/design/apply-smart-prototype.html`,
copied from `~/Downloads/apply-smart-prototype (3).html` (the newest, 2026-12-05 14:26). Commit straight to main in
small steps. Hard rules: no LLM call but the resume parse; never ship a matching change worse than the current model on
TEST; back up prod before changing it; migrations local first, then prod.

## Baseline before any change (2026-12-05)

- Live model v3 (match_formula setting), 12 features, 6 profile levels, Yours = top 250 or every p >= 0.5.
- Recorded TEST loss of v3: 0.158 (baseline.json `v3`). Re-measured at the start of step 1c on the current code: (see
  log).
- Local DB: 16,233 open jobs, 1,299 companies, 2 profiles. Prod backup of 2026-12-05 10:50 in `database/backups/`.

## Steps

| step | status | notes |
| --- | --- | --- |
| 1 profiles and parse | in progress | 1h (added mid-run by the user): cut parse tokens with a 20-resume golden set, changes a-h one at a time, keep only zero-loss; 5 parses/user/day; skip identical hashes. Report table. |
| 2 job data (pay, types, tidy, backfill) | todo | |
| 3 logos | todo | |
| 4 scoring (Yours rule, rescore rule, no blockers) | todo | |
| 5 UI | todo | |
| 6 lean codebase | todo | |
| 7 efficiency audit | todo | + 7b (added mid-run): data quality in the ingest code (cross-source duplicates keeping the employer copy, company-name suffix normalising, drop no-title/no-link/closed/non-AU), rerun existing jobs through it, fixture tests; speed on phones (FCP<1.5s, TTI<2.5s, tab/search<100ms, CLS<0.05; prebuilt cached visitor feed, first 30 rows, lazy logos, preloaded fonts with metric fallback, code splitting) proven by throttled Lighthouse + timing tests that fail on a miss. |
| 8 test, fix, push (prod) | todo | |
| 9 Prosple key | todo | |

## Log

- Copied the newest prototype over `docs/design/apply-smart-prototype.html`.
- Baseline re-measured on the unchanged code: TEST 0.158, VALIDATE 0.222 (scratchpad cal/baseline-v3.log).
- Local backup before any change: database/backups/local-20261205-pre-finish.dump.
- 0083 applied locally: levels entry/mid/senior; education objects; jobs.level/stage/credentials/graduation generated
  columns; job_matches.matched_title; list_matches returns matched_title; remove_title_matches dropped.
- Summaries recomputed for 3 levels (backfill:title-signals): 1,844 jobs changed, 1,496 new summaries embedded.
- Scoring rewritten (shortlist.ts scoringSql): one statement scores every open job, caps in SQL, Yours = score >= 30
  topped up to 250, saves and deletes in the same statement. Features: 6-level gaps -> 3, + stagePreferred,
  stageOther, internshipAfterStudy. confirmProfile: save, embed new titles, rescore (no per-title logic).
- TEST bar (old model on the updated labels, 10 profiles incl. cs_student_early): TEST 0.162, VALIDATE 0.202
  (scratchpad cal/old-newlabels.*; run from a worktree of HEAD against the restored pre-finish dump).
- New code + v3 weights unretrained: TEST 0.258. Retrain r1 (14 features): CV 0.2169, VALIDATE 0.162, TEST 0.205 (worse:
  nurse, marketing_coordinator). Cause: lead/exec merged into senior lost levelThreeAbove (-3.3). Added fact `leads`
  (lead/manager/head/exec title) + feature leadsForEntry. Retrain r2: CV 0.2179.
- User also asked (mid-run): faster first load and instant tab switching, especially on phones.
- Retrains r1/r2 failed TEST (0.205/0.224). Root causes found (not weight fitting): 3 levels lost the old 6-step level
  gap and the junior/lead/executive words in summaries and the profile text. Fix: levels stay 3 for people and
  display, but scoring uses a grade 0-5 (factChecks personGrade: entry <1y 0, entry 1y+ 1, mid 2, senior 3, lead 4,
  exec 5 from role titles; jobs: GRADES from level/stage/leads, facts.leads is now "lead"|"exec"), GRADE_WORDS in job
  and role summaries and the profile text. Bug fixed: a job with no level got gap 0. A health ad's "practising
  certificate" is met by AHPRA registration (was capping RN jobs off Yours).
- Full refits cross-validate worse than v3's weights (0.222 vs 0.218), so v4 = v3 weights + refit stage weights
  (stagePreferred 0.3178, stageOther -3.3953, internshipAfterStudy -0.7313). VALIDATE 0.153 (old 0.202), TEST 0.155
  (old 0.162), no TEST profile worse. Recorded as v4 in baseline.json; DEFAULT_MATCH_FORMULA = v4; 0083 deletes the
  match_formula setting. TEST was run 7 times this session while diagnosing (note for the report).
- jobs.leads is text (lead/exec) in 0083; locally recreated and facts rewritten; summaries recomputed (1,844).
