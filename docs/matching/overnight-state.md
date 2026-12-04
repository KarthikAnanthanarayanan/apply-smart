# Overnight matching job: state

Re-read this after any context compaction. Brief of 2026-12-04 23:18 AEDT: improve matching until the TEST ordering
loss is about 0.15, stop improving at 03:30 AEDT, then ship the best version that beats v2 on TEST.

## Hard rules (from the brief)

- Zero LLM in matching and scoring: no Gemini text generation in ingestion, job processing, features, training or
  scoring. Resume parsing keeps its one Gemini call, used only for the 4 new test resumes and the e2e tests.
- Gemini embeddings only for the one-off re-embed of role summaries and profiles. Gemini spend capped at US$4
  (ledger below); at the cap, no more Gemini calls.
- Real users: only re-embed profiles and rescore. Never ship anything worse than v2 on TEST.
- FINAL is labelled first and not looked at until step 6. TEST checked at most 5 times (count below).
- Stop at 03:30 AEDT. Only stop early if tests fail unfixably or prod breaks: then leave v2 live and write down why.

## Baseline to beat

v2 (live locally and in prod): TEST 0.249, VALIDATE 0.218 (`baseline.json`). Old 0.281, v1 0.258.

## Plan

0. This file. 1. FINAL set (about 40 jobs per profile, 13 profiles, 15% blind relabel), kept in `final.json`.
2. 4 new profiles (hospitality supervisor, high school teacher, graduate mechanical engineer, junior graphic designer)
   and about 150 pool labels per profile (about 10 per category 1-12, plus 30 random from Yours), 15% blind relabel.
3. Features: role_summary_match, title_word_overlap, skills_overlap, credentials_met, years_gap (+ unknown flag).
4. Loop by 5-fold CV over the pool (tune + validate + new pool labels), category-weighted.
5. Ship: SQL scoring from match_formula, retrain/check scripts, tests, e2e, prod backup, prod copy and rescore, push.
6. FINAL check once. Morning report in `overnight-report.md`.

## Decisions

- Labellers are Claude subagents given the frozen v4 rules (`labels.json` rules), the profile and the job's title,
  employer and cleaned ad, as the original labels were made. No Gemini is used for labelling.
- TEST stays the existing `test` split of `labels.json`, so the bar is v2's 0.249. Pool = tune + validate + new labels.

## Progress

- 23:18 started. Local Supabase up (16,233 jobs, 15,789 with ads).
- 23:22 4 new resumes written (`calibration/resumes/`), parsed once with the app's parser (4 Gemini calls), added to
  `profiles.json` (hospitality_supervisor senior, high_school_teacher mid, graduate_mechanical_engineer entry,
  junior_graphic_designer junior). Throwaway users for all 13 profiles kept locally until the end of the night (ids
  in the scratchpad `users-*.json`; delete them before finishing).
- 23:25 Samples drawn (seeded): FINAL 40 per profile like the original labels (20 from Yours or the 300 nearest
  titles, 10 from ranks 300-5,000, 10 deeper); pool about 120-140 per profile, about 10 per category 1-12 from a
  rule-based categoriser (`cats.py` in the scratchpad: no/short ad, agency, credential, stage, ranked, wrong level,
  ambiguous seniority, multi-role, same title other field, unusual title, adjacent good/poor ad fit), plus 30 random
  from Yours; niche profiles topped up from Yours and the 800 nearest titles.
- 23:50 Labelled by 52 subagent batches (2,487 judgements). Blind relabel 325 jobs: 315 agree (96.9%);
  marketing_coordinator 88%, all on ruling d (plain "Marketing Manager" with no stated reports). Ruling d' written
  (matches how the frozen v4 labels read it) and applied to 10 marketing jobs: agreement 318/325 (97.8%).
  FINAL in `calibration/final.json` (520 jobs); pool in `labels.json` split `pool` (1,686 jobs) with `selected`,
  `category`, `category_name`; rules addendum (4 new professions) and d' appended to the rules.

## Gemini spend ledger (US$)

| when | what | calls/texts | est. tokens | est. US$ |
| ---- | ---- | ----------- | ----------- | -------- |
| 23:22 | 4 resume parses (gemini-3.1-flash-lite, 8,172 in / 2,530 out tokens) | 4 | 10,702 | 0.01 |
| 23:24 | 13 profile embeddings + 8 new role titles (calibration users) | 21 texts | ~8,000 | <0.01 |

Total so far: 0.02 (rounded up)

## TEST checks used: 0 of 5

## Rounds

(none yet)
