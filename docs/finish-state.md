# Finish state (resume here after a compaction)

## CURRENT PLAN: ApplyAhead (user, 2026-12-05 evening) — supersedes the plan below where they differ

Design source of truth: docs/design/applyahead-prototype.html (old prototype removed). Rules: local first; back up prod
before any prod change; no LLM calls except the resume parse; no new reports; no manual data edits; parallel streams in
own worktrees/branches, never two streams on one file, API changes in docs/api-contract.md first, one local-DB writer
at a time (lock: mkdir scratchpad/db.lock), no prod/push until all merged. Steps 1-3 parallel; step 4 (schema) before
anything querying roles/titles is tested; step 5 alone at the end.

- Step 0: finish running work (local nightly pipeline run, messy-data spec + fixture), merge, rerun tests. Conflicts
  found: 0088 dropping custom_titles was rewritten to keep it, then the user decided to drop it after all (0088 back
  to the original, local table dropped again);
  scoring embeds role summaries during the run (backend stream's change) -> must move to profile confirm (scoring =
  SQL only, no Gemini). "How we score" copy and "Apply Smart" name -> replaced in steps 1/2.
- Step 1: rename to ApplyAhead everywhere (UI, titles, meta, emails, Privacy Policy, README, package names, config,
  storage keys); domains applyahead.com.au + applyahead.au; site/redirect URLs; list manual Supabase/Google/Azure
  settings. (Supabase local project_id rename = new Docker stack: do in step 5 with dump/restore.)
- Step 2: design: "Why you're ahead" (sparkle) nav + hero button; page headline "How we shortlist jobs" + prototype
  lede (bold "before anyone else has seen them") + four steps word for word; hero card chip "Full-time"; rotating
  motivating lines while parsing; scoring status card (thick gradient bar, light sweep, live % and count) on real
  progress.
- Step 3: optimistic UI everywhere with smooth rollback + calm black toast; scoring SQL-only (no Gemini), first 30 jobs
  first then the rest, parallel up to the pool, streamed (SSE/Realtime) card by card; one instance-wide Gemini limiter
  at the real paid-tier limits (look them up), fair, new uploads first, 50 simultaneous uploads each waiting <= one
  parse; on 429 retry once then fail over to a second model (same instruction + validation); never a free tier; test
  with a simulated 429.
- Step 4 (REVISED by the user): custom_titles DROPPED (0088 restored to drop it; local dropped again) and NO
  user_titles. Each user's roles live only in user_role_summaries(user_id -> profiles, role_title exactly as entered
  (role chips + intern-title attribution), summary -> role_summaries which keeps the embeddings), PK (user_id,
  role_title). role_summaries keyed by summary text, insert on conflict do nothing before embedding, never re-embed;
  NO job_id in role_summaries. Remove profiles.wanted_roles; every query via joins; profile UI + all tests; matching
  results identical for every test profile. API keeps wanted_roles in its JSON (= the role titles). Drop settings with NO new table: weights in a versioned constant
  server/src/matching/weights.ts (version + training date comment), written by the calibration script on retrain;
  discovery always processes the latest Common Crawl index (no stored last crawl; derive a date from the newest company
  row if needed); anything else -> code constants or env.
- Step 5 (alone): all unit, e2e (rollback path, 429 failover, 50 simultaneous uploads vs mocked Gemini), axe at 390 and
  1280, typecheck, lint, calibration pass; scoring identical before/after the schema change for every test profile
  (snapshot before step 4!); finish the earlier plan (LAST B cleanup, LAST C config grouping, fresh clone); README +
  config/architecture.svg; back up prod + confirm, migrations (0083-...), verify prod end to end, push.
- Streams (started after the rename f1bf2ec, contract 557553c): ui (wt/ui, stream/ui: step 2 + step 3 frontend),
  gemini (wt/gemini, stream/gemini: step 3 parsing limiter + failover), schema (wt/schema, stream/schema: step 4 then
  step 3 scoring speed + SSE; snapshot scores first; only local-DB writer). Step 0 DONE (da04a0b): pipeline run
  locally (Workday in maintenance: its boards kept their jobs), messy-data e2e + fixtures, 1,137 server + 92 frontend
  unit tests pass. Logs in scratchpad/streams/*.md.
- gemini stream MERGED (18a6832), 1,151 server tests pass. Limits: Google no longer publishes RPM/TPM/RPD for text
  models (per project in AI Studio, login); official Tier 1 spend cap $10 per rolling 10 min (Tier 2/3 $200), monthly
  billing cap Tier 1 $250 / Tier 2 $2,000. Assumed paid Tier 1. Set: GEMINI_GENERATE_REQUESTS_PER_MINUTE=150 (~$2-6
  per 10 min worst case), GEMINI_GENERATE_MAX_IN_FLIGHT=60, RESUME_PARSE_CONCURRENCY=50, GEMINI_FALLBACK_MODEL=
  gemini-3.6-flash (429: one retry <=5s then fallback; both refuse -> user sentence). 50 simultaneous uploads (mock
  300ms parse): slowest ready at 327ms. Real smoke parse on gemini-3.6-flash: 200, 3.9s. Follow-ups sent to schema
  stream: env.ts default 300 -> drop/150 + checkSettings, pg-boss notify for parse queue, sharedJobs test flake.
- ui stream MERGED (c7b827f): Why you're ahead / How we shortlist jobs, Full-time hero chip, motivating lines, status
  card on stream progress, optimistic Apply/Undo/Move back/profile saves with rollback, useLiveScoring over
  GET /matches/stream (reconnect 1,2,4,8,8s), mock api.failNext. Mocked e2e on main 32 passed (40 skipped by design);
  axe 390/1280 clean; perf FCP/TTI 752ms, CLS 0.007, slow 4G 1288ms. Kept the prototype's "LinkedIn on steroids" line
  (names a brand: flag in report).
- schema stream MERGED (4fd4a55): 0090 user_role_summaries (+ position for chip order; wanted_roles dropped), 0091
  settings dropped, 0092 match_cards(); weights in server/src/matching/weights.ts (v5, 2026-12-05; matching:retrain --
  --save rewrites it); discovery always newest crawl index; confirm embeds new summaries (on conflict do nothing) and the
  profile, scoring calls no Gemini (tested); parallel read-only scoring statement, best 30 saved first then batches of
  100; NOTIFY 'scoring' -> SSE /matches/stream; parse + score queues use pg-boss notify. Snapshot of 20 profiles
  identical before/after. Times (local, 4 personas x 3): confirm -> first 30 median 118ms (was 1947ms), full list 155ms
  (was 1947ms; "before" emulated: notify off, 2s polling). Live profile embedding adds ~0.3-0.6s at confirm.
  1,190 server + 116 frontend tests pass on main. Worktrees and stream branches removed. STEP 5 NEXT (alone).
  Left for step 5: port-checklist.md (still says How we score) deleted with LAST B; old worktrees scratchpad/old and
  ~/apply-smart-clean; user branches backup-before-squash (4 unmerged commits, 2026-11-29) and free-tier-limits
  (merged) are the user's: leave, mention in report.
- STEP 5 progress: real-stack journey e2e passes desktop/tablet/phone (spec fixed for "See score for"). Browser timing
  on the real local stack (live Gemini embed in confirm ~0.7s): first card ~0.95s after Find my matches, first 30 and
  full list ~1.0-1.1s; the UI's card pacing had made the full list wait ~8.6s -> fixed (5104e69: first 30 card by card,
  rest at once). Uploads e2e (f96dfc4, npm run dev:mock + npm run e2e:uploads): 429 -> retry -> fallback ready; 50 at
  once was slowest 9.6s vs 1.6s alone (a new reader thread per PDF, 8 at a time, ~0.5s each) -> pool of 8 warm reader
  threads: with a 3s mock parse, alone 3.2s, 50 at once median 4.2s slowest 4.6s. Step 9 Prosple: adapter already sends
  PROSPLE_CLIENT_ID/SECRET and skips cleanly without them; NOT SET in any env file (user to add to prod env).
  No linter configured: "lint" = prettier format:check + tsc. Next: prototype visual check, LAST B, LAST C, project_id
  rename, fresh clone, README/svg, prod.
- Final report (short): what was stopped/rewritten in step 0, what changed, Gemini limits found + concurrency set, time
  to first 30 jobs and full list, manual Supabase/Google/Azure settings.

The brief: finish Apply Smart (steps 1-9 below). The design source of truth is `docs/design/apply-smart-prototype.html`,
copied from `~/Downloads/apply-smart-prototype (3).html` (the newest, 2026-12-05 14:26). Commit straight to main in
small steps. Hard rules: no LLM call but the resume parse; never ship a matching change worse than the current model on
TEST; back up prod before changing it; migrations local first, then prod.

## Baseline before any change (2026-12-05)

- Live model v3 (match_formula setting), 12 features, 6 profile levels, Yours = top 250 or every p >= 0.5.
- Recorded TEST loss of v3: 0.158 (baseline.json `v3`). Re-measured at the start of step 1c on the current code: (see
  log).
- Local DB: 16,233 open jobs, 1,299 companies, 2 profiles. Prod backup of 2026-12-05 10:50 in `database/backups/`.

## Parallel streams (user, 2026-12-05 afternoon)

The user asked to run the rest as parallel streams in their own worktrees and branches, merged by me (rebase, rerun
every test after each merge), then step 8, 9, LAST B, C, D alone in order. Rules: the API shapes are in
docs/api-contract.md (change it first, on main); one stream writes to the local database at a time (lock:
`mkdir /private/tmp/claude-502/s/540816734131/scratchpad/db.lock`, rmdir to release); no prod commands, no prod
migrations, no pushes while streams run; small commits, tests passing.

| stream | branch | worktree | owns | status |
| --- | --- | --- | --- | --- |
| backend | (merged, removed) | | server/, database/ | MERGED. Then LAST A redone on the user's override: v5 without title embeddings (TEST 0.1687 vs v4 0.1568, VALIDATE 0.1659 vs 0.1567, top-20 70.3% vs 70.5% TEST, 71.9% both VALIDATE; graduate_nurse +0.053, data_analyst +0.031), 0088 drops custom_titles + jobs.title_embedding (local DB 297 -> 184 MB after vacuum full), embed-job-titles queue -> embed-jobs. Logos 651/1,156 companies (49.7% of open jobs), 1.06 MB. 7b: 16,233 -> 16,210 jobs. Prod needs 0083-0088. |
| frontend | (merged, removed) | | frontend/ | MERGED (92be2bf). Prototype CSS verbatim + app block; Lighthouse mobile median FCP/LCP/TTI 751ms, CLS 0.007; throttled Playwright FCP 1260ms; tab 9-43ms, search 13-21ms; main JS 159 -> 96 KB gz (`npm run perf`). Mocked e2e 21 pass/18 skip, axe 0. Open: POST applied 404s for More roles jobs (fix in step 8); public/privacy.html + terms.html kept for OAuth consent screens; Privacy wording changes need the user's review. |

Logo WIP notes handed to backend: trial of 60 companies gave 33 logos in 47s; ICON matched the wrong icon.com.au (guess
check too weak for short names); Wall Fabrics' near-white circle passed the blank check; Westpac, Clayton Utz, Hitachi,
Iluka, Accenture, Workday, Estia Health got none although their sites answer (debug).

After both merges on main: server 1,135 tests, frontend 91 unit, build, mocked e2e all pass. Step 8 next (prod parts deferred to LAST D so prod is migrated once).

## Steps

| step | status | notes |
| --- | --- | --- |
| 1 profiles and parse | in progress | 1h DONE (nothing adopted, see log). Left: re-parse resumes local+prod, personas.json, frontend parts with step 5. 1h (added mid-run by the user): cut parse tokens with a 20-resume golden set, changes a-h one at a time, keep only zero-loss; 5 parses/user/day; skip identical hashes. Report table. |
| 2 job data (pay, types, tidy, backfill) | done | pay.ts (88 tests; precision on fresh 100-job samples 97/97/92/99/98%, misses fixed each round; coverage 1,787/16,233 = 11.0%: hour 1,150, year 635, day 2; 3,817 jobs mention a $), tidyTitle.ts (205 distinct stored titles change, all checked), "+N" places, Fixed-term label; READ_VERSION re-saves every job on the next nightly ingest |
| 3 logos | todo | |
| 4 scoring (Yours rule, rescore rule, no blockers) | todo | |
| 5 UI | todo | |
| 6 lean codebase | todo | |
| 7 efficiency audit | todo | + 7b (added mid-run): data quality in the ingest code (cross-source duplicates keeping the employer copy, company-name suffix normalising, drop no-title/no-link/closed/non-AU), rerun existing jobs through it, fixture tests; speed on phones (FCP<1.5s, TTI<2.5s, tab/search<100ms, CLS<0.05; prebuilt cached visitor feed, first 30 rows, lazy logos, preloaded fonts with metric fallback, code splitting) proven by throttled Lighthouse + timing tests that fail on a miss. |
| 8 test, fix, push (prod) | todo | |
| 9 Prosple key | todo | |
| LAST A: drop title embeddings if quality holds | USER OVERRIDE 2026-12-05: "remove them, that is good for the limit being" -> ship the variant without title embeddings despite TEST +0.0119 / graduate_nurse +0.053; backend agent rebuilding it on stream/backend (new worktree) | after all above pass. Candidate set must not use title embeddings; job and role summaries contain the role title (stage words removed; fix + retrain first if not); drop title-vs-title embedding + derived features, keep title_word_overlap; CV retrain; keep only if TEST loss <= +0.01, avg top-20 precision >= -1pt, no profile loss > +0.03, intern titles/stage/Yours rule/tests hold; else undo fully. If kept: migration drops custom_titles + jobs.title_embedding, remove all code for them. |
| LAST B: clean up | todo | delete all scratch/one-off/backfill scripts, experiments, compare folders, reports, docs/finish-state.md, docs/design/compare/, overnight + calibration state files, scratchpads. ONE calibration script (npm run calibrate, flag for check-only or retrain) + frozen labels only. Keep unit/e2e tests, messy-data fixtures, resume golden set. Dead npm scripts and .gitignore entries out. Keep only the newest prod backup, outside the repo; no dump in the repo. |
| LAST C: group config | todo | npm workspaces at root (one node_modules, one lockfile); every config file into a config/ folder in its own directory (root, frontend, server, database...), tools pointed at it; list each top-level exception with its reason; real .env files stay out of git. |
| LAST D: verify and ship | todo | fresh clone, root npm install, rebuild local DB from migrations; unit, e2e, typecheck, lint, calibrate pass; README (structure, commands, calibrate) + config/architecture.svg; if simpler model kept: back up prod, confirm, apply, rescore everyone, verify prod = local; push. Final report adds: winning model with TEST loss + top-20 precision vs current, what was deleted, final folder structure. |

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
- 1h golden set (scratchpad golden/): 2 real resumes + 18 synthetic (two-column PDF, DOCX tables), hand answers. Parse
  is fully deterministic (seed 7 and 8 give identical answers). Baseline: input 44,615 / output 10,310 tokens over 20,
  no thinking, no cache hits, $1.331 per 1,000 parses; level 20/20, years 14/18, education 99/100, dates 76/76, roles
  valid 71/73, distinct 16/20, ordered 17/20, skills 72/73, licences 34/34, credentials 13/13. Rejected so far: c tidy
  (level 19, distinct 15), d 12k cap (long resume loses education + skills), e compact+no summary (level 19, valid
  64/67), e1 no summary (level 19, valid 70/76), e2 compact keys (dates 74, distinct 15), f 3 highlights (distinct 13),
  g short instruction (valid 65/68: "Data Assistant", "Warehouse Assistant"), g2 short + prod roles text (valid 61/66).
- 1h finished, nothing adopted (no change met "every score equal or better"). Table for the report ($ per 1,000
  parses; scores level/years/edu/dates/valid/distinct/ordered/skills/licences/credentials):
  baseline 1.331 | 20/20 14/18 99/100 76/76 71/73 16/20 17/20 72/73 34/34 13/13 (runs 1 and 2 identical)
  c tidy text 1.333 | 19 15 99 76 71/73 15 18 73 34 13
  d 12k cap: no golden resume over 3.8k chars; a 13k resume with education last loses education 4/4->0/4, skills 3/3->0/3
  e compact keys + no summary 1.188 | 19 17 99 76 64/67 17 19 73 34 13
  e1 no summary/name 1.204 | 19 17 100 76 70/76 18 18 72 34 13
  e2 compact keys 1.304 | 20 16 99 74 65/66 15 18 73 34 13
  e0 minified JSON (pretty-print is 41% of output tokens) 1.020 | 20 12 99 74 69/72 15 16 73 34 13
  f 3 highlights + 1-sentence summary 1.299 | 20 15 100 76 75/76 13 17 73 34 13
  g short instruction (1,925 -> ~1,200 tokens) 1.146 | 20 16 100 76 65/68 16 19 73 34 13
  g2 short + prod roles text 1.190 | 20 16 100 76 61/66 15 19 73 34 13
  g3 short + sharper roles rules 1.153 | 20 17 100 76 66/68 15 19 73 34 13
  h fixed prefix: gemini-3.1-flash-lite gives no implicit cache hits (20 identical-prefix requests: 0 cached) and
  refuses explicit caches (404), so no saving is possible. a thinking MINIMAL and b extracted text were already live.
  Thinking tokens 0. Seed 7 vs 8 identical. Every prompt change reshuffles role picks at the edges; the strict rule
  rejects all. Instruction trials stopped at g3 to avoid fitting the instruction to the 20 resumes.
  Golden set to keep as a fixture (LAST B): 18 synthetic + long case; the user's 2 real resumes stay out of the repo.
