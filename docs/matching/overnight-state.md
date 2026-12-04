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
- 23:35 Labelled by 52 subagent batches (2,487 judgements). Blind relabel 325 jobs: 315 agree (96.9%);
  marketing_coordinator 88%, all on ruling d (plain "Marketing Manager" with no stated reports). Ruling d' written
  (matches how the frozen v4 labels read it) and applied to 10 marketing jobs: agreement 318/325 (97.8%).
  FINAL in `calibration/final.json` (520 jobs); pool in `labels.json` split `pool` (1,686 jobs) with `selected`,
  `category`, `category_name`; rules addendum (4 new professions) and d' appended to the rules.

## Gemini spend ledger (US$)

| when | what | calls/texts | est. tokens | est. US$ |
| ---- | ---- | ----------- | ----------- | -------- |
| 23:22 | 4 resume parses (gemini-3.1-flash-lite, 8,172 in / 2,530 out tokens) | 4 | 10,702 | 0.01 |
| 23:24 | 13 profile embeddings + 8 new role titles (calibration users) | 21 texts | ~8,000 | <0.01 |
| 23:50 | role summaries of every local job and the 13 profiles' roles (12,785 distinct texts, scratch table) | 12,785 texts | ~408,000 | 0.08 |
| 00:15 | backfill run by mistake without `--from`: 1,600 local job summaries embedded again before it was stopped (same vectors) | 1,600 texts | ~51,000 | 0.01 |

| 00:40-01:00 | retrain and check runs (13 throwaway profiles embedded each run, 6 runs), e2e journey (1 resume parse, its profile and role summaries) | ~90 texts + 1 parse | ~60,000 | 0.02 |
| 01:25-02:00 | TEST check 3, prod rescore (new role summaries), both FINAL runs (13 throwaway profiles each) | ~120 texts | ~35,000 | 0.01 |

Total: about 0.14 (well under the 4.00 cap). No Gemini calls after the FINAL runs.

## TEST checks used: 3 of 5

1. 00:12 round 6 config (v2 features + title_word_overlap, level three+ above, role_summary_match, field match;
   direct fit lam 0.01 tau 0.25): TEST 0.1805 (v2 0.249). graduate_nurse 0.597 (v2 0.188) and marketing 0.648 (v2
   1.033) are the worst; to work on from the pool only.
2. 00:08 same config retrained on the pool with round c: TEST 0.1864 (nurse 0.604, marketing 0.683, the 7 others
   0.000-0.167). The pool shows many nurse jobs asking 2 years mapped to mid (two above entry) yet labelled GOOD.
3. 01:25 the shipping pipeline end to end (`calibrate:check --record v3`): TS retrain (pairFit.ts, lam 0.03 tau 0.25
   chosen by 3-seed CV 0.2134; v2 on the same held-out jobs 0.2920), 128-d half summary embeddings, SQL scoring.
   TEST 0.158 over the 9 profiles with TEST labels (v2 0.2495, which the new pipeline reproduces exactly with v2's
   weights: TEST 0.2495, validate 0.2181). Per profile: cs 0.167 (v2 0.267), data 0.125 (0.103), nurse 0.604 (0.188,
   clearly worse), electrician 0.017 (0.325), accountant 0.018 (0.027), marketing 0.398 (1.033), two_roles 0.095
   (0.095), sonographer 0 (0), three_roles 0 (0.208). (calibrate:check averaged over all 13 profiles, 4 of which have
   no TEST labels; fixed to average over profiles with pairs, recorded v3 corrected from the saved results.)

## Rounds

CV = 5-fold over the pool (tune + validate + pool labels, 13 profiles), folds stratified by profile and label, mean
of 3 seeds; loss is the mean over profiles of the pair loss on each held-out fold (off-list ranks below all). The
Python simulator reproduces v2 exactly (TEST 0.2495 vs recorded 0.249). Category weights = share of the category in
the 13 profiles' v2 Yours lists / share in training, clipped to 0.25-4.

| round | change | CV | kept |
| ----- | ------ | -- | ---- |
| 0 | v2's 8 features refitted (pointwise logistic, category-weighted) | 0.2735 | baseline |
| 0 | same, unweighted | 0.2588 | no: the brief asks for weighting; revisit |
| 1 | + title_word_overlap (share of role words in the job title, max over roles) | 0.2432 | yes |
| 1 | + skills_overlap / credentials_unmet / years_gap(+unknown) / field match / role_summary_match, one at a time | 0.27-0.32 | no (each worse or no better) |
| 2 | pairwise ranking logistic (GOOD-BAD, GOOD-OKAY difference vectors), recalibrated | 0.302 | no: ignores list membership |
| 3 | + level three or more above (entry profiles: senior jobs nearly all BAD) | 0.2396 | yes |
| 4 | direct fit: smooth pair loss with off-list term (L-BFGS from the pointwise fit, L2 to it), lam 0.01 tau 0.25 | 0.2270 | yes |
| 5 | + role_summary_match (direct fit; it hurt the pointwise fit) | 0.2097 | yes |
| 5 | + skills_overlap / credentials_unmet / years over+unknown / exact title / hinges / below-senior / early-above | 0.229-0.249 | no |
| 6 | + field match (job title's field = nearest role's field) | 0.2060 | yes |
| 6 | + role summary gap / exact title / years / skills / credentials / level unknown / hinges on top | 0.209-0.223 | no |
| 7 | + early-career level interactions (fits, unknown, stage job) | 0.206-0.214 | no |
| 8 | boosted trees (depth 2-3, 10-50 trees, monotonic, leaf 30-100) on the linear logit, same smooth loss | 0.208-0.214 | no: never beat linear on CV |
| c | 630 more pool labels (7 worst profiles, the round-6 model's top unlabelled jobs + random from its ranks 70-500), blind 60/63 agree | (pool changed: round-6 config now 0.2143) | yes |
| 9 | on the bigger pool: unweighted 0.2179, other lam/tau 0.215-0.219; + skills / credentials / years / summary gap / exact title / level unknown / gap / early / hinges 0.211-0.237; dropping any kept feature 0.2147-0.2189 | best stays 0.2143 | features frozen |

Feature set frozen (round 9): v2's 8 + title_word_overlap, level_three_above, role_summary_match, field_match; direct
fit lam 0.01 tau 0.25, category-weighted. years_gap is not used, so jobFacts keeps no years (no facts backfill).

## Shipping (step 5) progress

- 00:20-01:00 pipeline built (uncommitted until tests pass): `signals.ts` (title words, field, summaries), ingest
  stores `raw_data.title_words/title_field/summary`, migration 0080 (generated columns title_words, title_field,
  seniority; `summary_embedding`; `role_summaries`; summary embedding RPCs and copy trigger), `embedJobSummaries` in
  ingest and the nightly worker, `embedRoleSummaries` at scoring, `backfill:title-signals` (`--from`/`--export`
  move summary embeddings between databases without Gemini), shortlist SQL with the 12 features.
- Speed (local, 13 calibration users, median of 26 runs): v2 before tonight 74-80 ms. First new SQL 84-85 ms:
  every new column and the summary embedding sat in TOAST. Fixed by keeping everything scoring reads in the row:
  content_embedding stored plain (as 0066 did for titles), title words/field/seniority `main`, summary embedding
  cut to its first 128 dimensions at half precision (CV 0.2148 vs 0.2143 full: noise; 768 half 0.2154, 256 half
  0.2179, so CV moves ±0.003 on any tiny change), level gap worked out in the parallel scan. Now 57-59 ms; v2's SQL
  on the same layout 56 ms. The GIN index on title_words is gone (unused).
- 00:41-00:57 retrain rewritten in TS (pairFit.ts, port checked against Python: same weights to noise), 3-seed CV
  picks lam 0.03 tau 0.25 (CV 0.2134, v2 0.2920); saved locally; calibrate:check with pool/final splits,
  per-category results, --formula; unit tests for every new piece (972+ pass), typecheck and Prettier clean,
  schema rebuild matches local, e2e journey passes (desktop), Q8 (250+ in Yours) and R3 (weak only at the end) pass.
  Committed 317fc8d (not pushed yet).
- 01:00 prod backup `database/backups/prod-20261205-0100.dump` (+ auth users), restored in as-schema-check: every
  table's row count matches prod. v2 on prod before: median 1,203 ms a user (2 users, network included).
- 01:01-01:04 migration 0080 applied to prod. 01:05-01:27 backfill:title-signals on prod with `--from` the local
  export: 16,233/16,233 jobs given their signals, 12,767 summaries loaded giving all 16,233 jobs one, 0 embedded by
  Gemini. VACUUM FULL jobs (317 MB bloated heap back to 125 MB). match_formula set to v3 (v2's kept in the
  scratchpad). Both prod users rescored: their saved matches equal the local copies' exactly (same jobs, same
  scores). Prod scoring now median 854 ms a user (v2 before 1,203 ms, worst 8.5 s).
- README diagram (config/architecture.svg) updated: title signals, summaries, level 3+ up, 12 weights, retrain.
- Main pushed to origin through f7f5441.

## Step 6: FINAL (run once)

- Categories added to FINAL's 520 jobs with the same categoriser as the pool, for per-category results.
- `calibrate:check --split final`: **v3 0.241, v2 0.309** (via `--formula` with v2's weights in the 12-weight form)
  over the 7 profiles with FINAL pairs (the other 6 have no GOOD job in FINAL). Recorded as `final` under v2 and v3
  in `baseline.json`. FINAL is clearly worse than TEST (0.241 vs 0.158) but v3 still beats v2 on FINAL by 0.068;
  v2 also drops (0.309 vs 0.249). Worst: graduate_mechanical_engineer 0.778 (v2 1.049), three_roles 0.350 (v2
  0.200, worse), hospitality_supervisor 0.350 (v2 0.424). v3 equal or better than v2 in every FINAL category.

## Finish

- Clean-up: tonight's 13 local calibration users deleted (the 9 older ones left), local scratch table
  `overnight_summary_embeddings` dropped (all 16,233 local jobs keep their summary embedding), temp scripts and e2e
  output removed, local API and worker stopped. Prod backup kept in `database/backups/prod-20261205-0100.dump`.
- Final checks on main: server 974 tests pass, frontend 67 pass, both typechecks and Prettier clean.
- Prod re-checked: `match_formula` is v3, 16,233/16,233 jobs have a summary embedding.
- Morning report: `overnight-report.md`. Done.
