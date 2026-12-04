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

## Gemini spend ledger (US$)

| when | what | calls/texts | est. tokens | est. US$ |
| ---- | ---- | ----------- | ----------- | -------- |

Total so far: 0.00

## TEST checks used: 0 of 5

## Rounds

(none yet)
