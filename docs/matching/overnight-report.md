# Overnight matching job: morning report

Brief of 2026-12-04 23:18 AEDT: improve job matching until the TEST ordering loss is about 0.15, then ship it.

## Summary

- **Shipped:** match model v3 is on main and in production.
  - Prod has migration 0080 and every job's title signals and summary.
  - `match_formula` holds the v3 weights.
  - Both prod users are rescored, and their saved matches equal the local copies exactly.
- **TEST: 0.158 against v2's 0.249** (old 0.281, v1 0.258). That is a 37% cut, close to the 0.15 goal.
- **FINAL: 0.241 against v2's 0.309.** FINAL is **clearly worse than TEST** (0.241 against 0.158). The goal of about
  0.15 holds on TEST only, not on the held-out FINAL set.
  - v3 still beats v2 on FINAL, by 0.068 (22%).
  - v2 drops on FINAL as well (0.309 against 0.249).
  - FINAL is thin: only 7 of its 13 profiles have GOOD jobs to order, with 1 to 6 GOOD each.
  - Most of FINAL's loss comes from three profiles: graduate_mechanical_engineer 0.778, three_roles 0.350 and
    hospitality_supervisor 0.350.
- **One clear regression: graduate_nurse on TEST is 0.604 against v2's 0.188.** It is not fixed: tuning against it
  would mean steering by TEST. The cause is below. On FINAL, nurse is equal (0.067 for both).
- **No LLM in matching or scoring.** Gemini spend was about **US$0.14** of the US$4 cap.
- **Scoring is faster than v2:**
  - locally, 57–59 ms a user against 74–80 ms
  - on prod, a median of 854 ms a user against 1,203 ms (v2's worst run took 8.5 s)

**How loss is measured** (lower is better):
- It is the calibration pair loss: the wrong share of GOOD-BAD pairs plus the wrong share of GOOD-OKAY pairs.
- A job off the Yours list ranks below every listed one. Ties count as half right.
- A wrong pair whose GOOD job is off the list counts twice.
- Overall is the mean over the profiles that have pairs in that split.
- G>B and G>O are the shares of GOOD-BAD and GOOD-OKAY pairs ordered right.

## TEST (9 profiles with TEST labels)

| profile | old loss (G>B, G>O) | v1 loss (G>B, G>O) | v2 loss (G>B, G>O) | v3 loss (G>B, G>O) |
| --- | --- | --- | --- | --- |
| cs_student | 0.200 (100%, 80%) | 0.267 (100%, 73%) | 0.267 (100%, 73%) | 0.167 (100%, 83%) |
| data_analyst | 0.123 (98%, 90%) | 0.051 (99%, 96%) | 0.103 (98%, 92%) | 0.125 (100%, 88%) |
| graduate_nurse | 0.246 (95%, 80%) | 0.264 (99%, 75%) | 0.188 (100%, 81%) | 0.604 (96%, 56%) |
| electrician | 0.436 (84%, 72%) | 0.461 (81%, 88%) | 0.325 (84%, 95%) | 0.017 (98%, 100%) |
| accountant | 0.442 (99%, 57%) | 0.036 (100%, 96%) | 0.027 (100%, 97%) | 0.018 (100%, 98%) |
| marketing_coordinator | 0.226 (88%, 89%) | 0.648 (87%, 71%) | 1.033 (79%, 64%) | 0.398 (92%, 68%) |
| two_roles | 0.607 (80%, 60%) | 0.404 (93%, 67%) | 0.095 (100%, 90%) | 0.095 (100%, 90%) |
| sonographer | 0.000 (100%, 100%) | 0.000 (100%, 100%) | 0.000 (100%, 100%) | 0.000 (100%, 100%) |
| three_roles | 0.250 (100%, 75%) | 0.188 (100%, 81%) | 0.208 (100%, 79%) | 0.000 (100%, 100%) |
| **overall** | **0.281** | **0.258** | **0.249** | **0.158** |

Per category (v2 and v3 only: the recorded old and v1 runs have no categories). Each cell gives pairs, the share
ordered right, and loss:

| kind of job | v2 | v3 |
| --- | --- | --- |
| unrelated | 594, 97%, 0.054 | 594, 99%, 0.019 |
| licence, clearance, registration or citizenship | 333, 94%, 0.071 | 333, 91%, 0.107 |
| no or short ad | 257, 88%, 0.183 | 257, 88%, 0.163 |
| normal | 255, 91%, 0.102 | 255, 97%, 0.031 |
| unusual title, right role | 247, 91%, 0.156 | 247, 95%, 0.057 |
| right role, wrong level | 200, 92%, 0.125 | 200, 94%, 0.065 |
| adjacent, good ad fit | 138, 91%, 0.094 | 138, 94%, 0.058 |
| seniority-ambiguous title | 90, 74%, 0.439 | 90, 88%, 0.122 |
| recruiter or agency | 61, 100%, 0.000 | 61, 100%, 0.000 |
| stage variant | 34, 88%, 0.118 | 34, 97%, 0.029 |
| multi-role: one role or between | 19, 100%, 0.000 | 19, 100%, 0.000 |
| company-specific or ranked title | 3, 100%, 0.000 | 3, 100%, 0.000 |

The only category that got worse is licence, clearance, registration or citizenship (94% → 91%). It is almost all
the nurse regression.

Top-20 precision: GOOD jobs out of the labelled jobs in each top 20.

| profile | v2 | v3 |
| --- | --- | --- |
| cs_student | 4/8 (50%) | 4/5 (80%) |
| data_analyst | 3/5 (60%) | 3/5 (60%) |
| graduate_nurse | 1/2 (50%) | 2/3 (67%) |
| electrician | 3/4 (75%) | 4/4 (100%) |
| accountant | 4/4 (100%) | 3/3 (100%) |
| marketing_coordinator | 3/3 (100%) | 3/4 (75%) |
| two_roles | 3/4 (75%) | 3/4 (75%) |
| sonographer | 1/8 (13%) | 1/5 (20%) |
| three_roles | 3/5 (60%) | 3/6 (50%) |

Other splits:
- VALIDATE: v2 0.245, v3 0.222. (First recorded as 0.218 and 0.197, divided by all 9 profiles; sonographer has no
  GOOD job in VALIDATE, and calibrate:check averages over the 8 that have pairs, as TEST and FINAL do.)
- Pool, 5-fold cross-validation (3 seeds, held-out folds): v2's weights 0.292, v3 0.213.

## FINAL (run once, at the end; 7 of 13 profiles have GOOD jobs to order)

old and v1 can't be run on FINAL: their scoring code was replaced before tonight, and only their TEST and VALIDATE
results were recorded. data_analyst, marketing_coordinator, two_roles, sonographer, high_school_teacher and
junior_graphic_designer have no GOOD job in FINAL, so they have no pairs and are left out.

| profile | v2 loss (G>B, G>O) | v3 loss (G>B, G>O) |
| --- | --- | --- |
| cs_student | 0.000 (100%, 100%) | 0.000 (100%, 100%) |
| graduate_nurse | 0.067 (100%, 93%) | 0.067 (100%, 93%) |
| electrician | 0.296 (89%, 81%) | 0.070 (98%, 95%) |
| accountant | 0.125 (100%, 88%) | 0.075 (100%, 92%) |
| three_roles | 0.200 (100%, 80%) | 0.350 (100%, 65%) |
| hospitality_supervisor | 0.424 (96%, 62%) | 0.350 (100%, 65%) |
| graduate_mechanical_engineer | 1.049 (95%, 0%) | 0.778 (97%, 25%) |
| **overall** | **0.309** | **0.241** |

Per category (pairs, share ordered right, loss):

| kind of job | v2 | v3 |
| --- | --- | --- |
| unrelated | 363, 100%, 0.000 | 363, 100%, 0.000 |
| licence, clearance, registration or citizenship | 281, 96%, 0.044 | 281, 97%, 0.030 |
| no or short ad | 216, 90%, 0.100 | 216, 95%, 0.046 |
| adjacent, good ad fit | 149, 92%, 0.077 | 149, 94%, 0.057 |
| unusual title, right role | 118, 90%, 0.102 | 118, 95%, 0.051 |
| seniority-ambiguous title | 104, 91%, 0.087 | 104, 97%, 0.029 |
| right role, wrong level | 64, 76%, 0.242 | 64, 91%, 0.094 |
| stage variant | 46, 91%, 0.087 | 46, 91%, 0.087 |
| multi-role: one role or between | 23, 85%, 0.152 | 23, 96%, 0.043 |
| recruiter or agency | 17, 94%, 0.059 | 17, 94%, 0.059 |
| adjacent, poor ad fit | 7, 100%, 0.000 | 7, 100%, 0.000 |
| normal | 4, 88%, 0.125 | 4, 100%, 0.000 |
| company-specific or ranked title | 2, 100%, 0.000 | 2, 100%, 0.000 |

On FINAL, v3 is as good as or better than v2 in every category.

Top-20 precision on FINAL (GOOD out of labelled in the top 20). FINAL has few labelled jobs near the top, so this
says little:

| profile | v2 | v3 |
| --- | --- | --- |
| cs_student | 0/0 | 1/1 |
| graduate_nurse | 0/1 | 0/1 |
| electrician | 0/0 | 0/0 |
| accountant | 0/0 | 0/0 |
| three_roles | 0/0 | 0/0 |
| hospitality_supervisor | 1/2 | 2/2 |
| graduate_mechanical_engineer | 0/2 | 0/0 |

**FINAL is clearly worse than TEST**, 0.241 against 0.158, for three reasons:
- **FINAL is harder for both models.** v2 also rises, from 0.249 to 0.309.
- **One or two GOOD jobs drive a profile's loss.** graduate_mechanical_engineer has 2 GOOD and 2 OKAY jobs; both GOOD
  jobs rank below the OKAY ones (G>O 25%), which alone adds 0.778 / 7 = 0.111 to the overall.
- **three_roles is worse than v2** (0.350 against 0.200). Its single GOOD job ranks below some OKAY jobs. The
  calibrate:check rule Q9 also flags its top 20 as split 3/17/0 across its three roles.

The 0.15 goal should be read as met on TEST only.

calibrate:check's rule checks fail fewer times with v3 than with v2 on both splits:

| split | v2 failures | v3 failures |
| --- | --- | --- |
| TEST | 37 | 36 |
| FINAL | 63 | 58 |

They were failing before tonight too: mostly D2 to D5, how scores spread, and R1, BAD jobs in the top 100.

## The nurse regression (TEST graduate_nurse 0.604, v2 0.188)

**What happens:** Registered Nurse jobs (GOOD) and Enrolled or Clinical Nurse jobs (OKAY) look almost the same on
the signals v3 uses most:
- summary similarity is 0.93–0.98 for both
- title similarity is 0.86–1.00 for both

**Why v2 did better:** v2 leaned almost entirely on title similarity (a net 25.7 per unit within a user's list). v3
spreads that over title similarity (net 2.35), the summary (14.2) and title words (1.38). So for nurses, ad fit
decides the order, and the TEST OKAY jobs often have better-fitting ads.

**Why it isn't fixed:** the pool labels disagree with the original nurse labels. Many pool nurse jobs that ask for
2 years are mapped to mid level and still labelled GOOD. The pool, which v3 was trained on, gets better for nurses
(CV nurse 0.309 against v2's 0.406). A fix aimed at the TEST nurse jobs would be tuning on TEST.

**Effect in prod:** the one prod account with nurse roles had 309 jobs in Yours, all with p ≥ 0.5: nurse titles
score high across the board. It turned out to be a leftover e2e test account (`apply-smart-e2e-flows@example.com`),
not a real user, and was deleted the next morning.

**Worth doing next:** add a feature that separates "registered" from "enrolled" in a title, or rule on the label
question first.

## Rounds tried

Cross-validation (CV) setup:
- 5 folds over the pool: tune, validate and the new pool labels, 13 profiles.
- Folds are stratified by profile and label; results are the mean of 3 seeds.
- Training is category-weighted: each category's share of the v2 Yours lists over its share of the training jobs,
  clipped to 0.25–4.
- Lower is better. A Python simulator reproduced v2 exactly (TEST 0.2495).

| round | change | CV | kept |
| --- | --- | --- | --- |
| 0 | v2's 8 features refitted (pointwise logistic, category-weighted) | 0.2735 | baseline |
| 0 | the same, unweighted | 0.2588 | no: the brief asks for weighting |
| 1 | + title word overlap (share of the role's words in the job title) | 0.2432 | yes |
| 1 | + skills overlap, unmet credentials, years gap (with an unknown flag), field match or role summary match, one at a time | 0.27–0.32 | no |
| 2 | pairwise ranking logistic, recalibrated | 0.302 | no: ignores whether a job makes the list |
| 3 | + level three or more above | 0.2396 | yes |
| 4 | direct fit of a smooth pair loss with an off-list term (L-BFGS from the pointwise fit, held near it) | 0.2270 | yes |
| 5 | + role summary match (with the direct fit) | 0.2097 | yes |
| 5 | + skills, credentials, years, exact title, hinges, below-senior or early-above | 0.229–0.249 | no |
| 6 | + field match | 0.2060 | yes |
| 6 | + summary gap, exact title, years, skills, credentials, unknown level or hinges, on top | 0.209–0.223 | no |
| 7 | early-career level interactions | 0.206–0.214 | no |
| 8 | boosted trees on the linear score (depth 2–3, 10–50 trees, monotonic) | 0.208–0.214 | no: never beat linear |
| c | 630 more pool labels (the 7 worst profiles; blind relabel 60/63 agree) | the round-6 setup now scores 0.2143 | yes |
| 9 | on the larger pool: unweighted, other lambda and tau, each rejected feature again, dropping each kept feature | best stays 0.2143 | features frozen |
| ship | TypeScript retrain (pairFit.ts) with 3-seed CV grid; summaries cut to 128 dimensions at half precision | 0.2134 (v2 0.2920) | shipped |

TEST was checked 3 times of the 5 allowed:
- round 6: 0.1805
- round 6 retrained on the larger pool: 0.1864
- the shipping pipeline end to end: 0.158, which is what shipped

Nothing was tuned on TEST results.

## Final weights (v3)

p = 1 / (1 + e^-(intercept + the sum of each weight × its feature)). The fit was a pair-order fit on 3,033 labels,
with lambda 0.03 and tau 0.25.

| weight | value | what it does |
| --- | --- | --- |
| intercept | -17.608 | Sets the baseline, so a strong match lands near p 0.5. That decides how many jobs beyond the minimum of 250 make Yours. |
| roleMatch | 3.0434 | The title's similarity to the nearest wanted role: +0.1 similarity adds 0.30 to the log-odds. |
| roleMatchGap | -0.6944 | Taken with roleMatch, a job's own title similarity counts a net 2.35. The user's best title similarity adds 0.69 times itself to every job on their list, so users whose roles have no close title on the market get lower p across the list. |
| fitZ | 0.7667 | Each standard deviation of ad-to-profile similarity above the average ad adds 0.77. |
| hasAd | -1.8459 | A job with an ad starts 1.85 below one without; it pulls level once its ad fits 2.4 standard deviations above average. v2 had the same pattern (-2.01). |
| levelBelow | 0.354 | A job below the user's level gets +0.35 against a job that states no level. |
| levelFits | 0.3512 | A job at the user's level gets +0.35. |
| levelOneAbove | -0.0089 | One level up is treated like a job that states no level. |
| levelTwoAbove | -0.6606 | Two or more levels up costs 0.66. |
| levelThreeAbove | -3.3395 | Three or more up costs 3.34 more, about 4.0 in all, which keeps senior jobs off entry-level lists. |
| titleWordOverlap | 1.3837 | A title containing every word of a wanted role (stage and seniority words dropped) adds 1.38. |
| roleSummaryMatch | 14.1959 | The strongest signal: similarity of the job's summary (role, field, level, must-haves) to the user's role summary. Summaries share one template and sit close together, so +0.1 similarity is worth 1.42. |
| fieldMatch | 0.2274 | A title in the same field as the nearest role (health, tech, trades and so on) adds 0.23. |

## Gemini spend (cap US$4)

The only text-generation calls tonight were the app's resume parser: 4 parses for the new test profiles and 1 in the
e2e journey. Everything else was embeddings.

| what | texts or calls | est. US$ |
| --- | --- | --- |
| 4 resume parses for the new test profiles (gemini-3.1-flash-lite) | 4 | 0.01 |
| 13 profile embeddings + 8 new role titles | 21 | <0.01 |
| role summaries for every local job and the 13 profiles' roles | 12,785 | 0.08 |
| a backfill run by mistake that embedded 1,600 local summaries a second time (same vectors) | 1,600 | 0.01 |
| retrain and check runs (13 throwaway profiles each), e2e journey (1 parse + its embeddings) | ~90 + 1 parse | 0.02 |
| TEST check 3, prod rescore role summaries, both FINAL runs | ~120 | 0.01 |
| **total** | | **about 0.14** |

Prod's 12,767 job summaries were copied from the local database, so they cost no Gemini calls.

## Zero LLM in matching and scoring

- **In the code:** the only Gemini text generation is `generateStructured` (`server/src/ai/llm/structured.ts`), and
  its only caller is `server/src/resumes/parseResume.ts`. Ingest, job processing, features, training and scoring call
  no LLM.
  - Title words, field and summary text are rules in `signals.ts`.
  - Summaries are embedded with gemini-embedding-2. Embeddings are the only Gemini use at scoring, and only for a
    role summary not seen before.
- **At runtime:** `calibrate:check` and `matching:retrain` count every Gemini generation request and fail if there is
  one. Every run tonight passed with 0, including both FINAL runs.

## Production and main

**Prod backup:** taken before the migration (`database/backups/prod-20261205-0100.dump`, plus its auth-users dump)
and restored in the `as-schema-check` container, where every table's row count matched prod. It was removed in the
morning clean-up, along with the restored copy.

**Prod changes:**
- migration 0080 applied
- `backfill:title-signals` gave all 16,233 jobs their title words, field and summary embedding (0 Gemini calls)
- VACUUM FULL brought the jobs heap back from 317 MB to 125 MB
- `match_formula` set to v3; v2's old setting is saved for rollback, see below
- both users rescored, matching the local copies line for line
- checked just now: `match_formula` is v3 (`pair order (pairFit.ts)`), and 16,233 of 16,233 jobs have a summary
  embedding

**main:**
- pushed to origin, through f7f5441: model, migration, tests, scripts and the README diagram
- this report and the FINAL results follow in the next commits

**Checks on the final main:**
- server unit tests: 974 pass
- frontend: 67 pass
- both typechecks clean
- Prettier clean
- schema rebuild matches
- e2e journey passed earlier tonight, with 250+ in Yours and weak matches only at the end

**Rollback, if needed:** set prod's `match_formula` to v2's weights in the 12-weight form, then rescore. These
are the weights; the new pipeline reproduces v2 exactly with them (TEST 0.2495, VALIDATE 0.2454):

| weight | v2 value |
| --- | --- |
| intercept | -23.2417 |
| roleMatch | 25.7314 |
| roleMatchGap | -0.7627 |
| fitZ | 0.7417 |
| hasAd | -2.0091 |
| levelBelow | -0.0646 |
| levelFits | 0.06 |
| levelOneAbove | -0.0798 |
| levelTwoAbove | -1.1914 |
| titleWordOverlap, levelThreeAbove, roleSummaryMatch, fieldMatch | 0 |

Two things to know before rolling back:
- **Don't restore prod's old 8-weight setting as it was.** The new 12-weight schema rejects it, so scoring falls
  back to v3's defaults.
- **Reverting the code to fd253a5** (the commit before 317fc8d) **also works.** The old code ignores the 12-weight
  setting and the new columns, and uses its own v2 defaults.

## Speed

| where | v2 | v3 |
| --- | --- | --- |
| local, a user (13 calibration users, median of 26 runs) | 74–80 ms | 57–59 ms |
| prod, a user (2 users, network included) | median 1,203 ms, worst 8,552 ms | median 854 ms |

v2's SQL on the new layout runs in 56 ms locally, so the 4 new features cost about 2 ms. The speed-up comes from
keeping everything scoring reads in the row instead of TOAST.

## Known limitations and follow-ups

- **The nurse regression**, above.
- **`titleField` misses some plurals,** e.g. "drivers". Field match then says no, which costs those jobs 0.23.
- **36 prod jobs have a summary starting "Role: ."** Their title has no words left once stage and seniority words go,
  for example "Graduate". They still get a field, level and must-haves.
- **FINAL is small** (7 profiles with pairs, 720 pairs). Its per-profile numbers swing on one or two jobs.
- **Clean-up:**
  - overnight: tonight's 13 local throwaway calibration users, the local scratch table
    `overnight_summary_embeddings`, the temp scripts, the e2e output, and the local API and worker
  - the next morning:
    - the leftover e2e test account, from prod and local
    - the 9 older local calibration users
    - every prod dump in `database/backups`
    - the scratch databases in `as-schema-check`
    - both databases now hold only the two real accounts
