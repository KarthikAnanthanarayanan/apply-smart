---
name: backend-audit
description: Repeatable bug hunt over apply-smart's backend (server/src, database/queries, database/migrations, scripts) and its live Supabase database. Use when asked to audit, review or harden the backend, hunt for bugs, or check the live data is consistent. Runs in rounds until two in a row find nothing worth fixing, or a time limit passes.
---

# Backend audit

A loop: each round reads the code, tries to break the running system, checks the live database, fixes what is
really wrong, and records the rest. Stop after **two complete rounds in a row that find nothing worth fixing**, or
when the time limit the user gave has passed. Note the start time before round 1 (`date`).

## Ground rules

These hold every round, whatever a finding tempts you to do.

- **Off limits** unless the user says otherwise: embedding code (`server/src/ai/embeddings/`, `embed.ts`,
  `similarity.ts`, the embedding queries in `database/queries/standardTitles.ts` and `titles.ts`), `standard_titles`
  data, the `embed-missing` step, `linkNewTitles`, and the order of the nightly chain in `server/src/worker/index.ts`.
  Never spend embedding quota. Generation quota only as the user allows (ask, or keep to a stated cap).
- **Comments**: never change, add or delete one, however long or outdated, except comments on code you delete
  outright. That includes new files: write them without comments. Moving a comment to another line counts as
  changing it.
- **Tests**: never weaken a test to make it pass. Every fix gets a test that fails on the old code and passes on the
  new: check this by stashing the fix and running the test.
- **Data**: never hand-correct data; fix the code that produced it, then let the normal path (a re-ingest, the
  nightly cleanse) repair it. Touch live data only through throwaway users or companies you create and delete in the
  same run, or inside a transaction you roll back. When a live change is blocked by permissions, write it as a
  migration or SQL file, leave it unapplied, and list it.
- **Schema**: a schema change is a new numbered file in `database/migrations/`, applied to live in one transaction
  (`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f ...`). After any schema change, run the rebuild check below.
- **Each fix**: reproduce it, fix the root cause, add the test, `npm run typecheck`, `npm test` (all of it, from
  `server/`), commit on its own, push to main. Stage files by name: the user may have uncommitted work of their own.
- Report design choices (not bugs) to the user instead of changing them. If a change doesn't make the code clearly
  better, leave it.

## Setup

```sh
cd server && set -a && source .env && set +a   # DATABASE_URL, Supabase and Gemini settings
npm run typecheck && npm test                  # baseline: note the count, everything must pass
npx tsc --noEmit --noUnusedLocals --noUnusedParameters   # dead locals, imports and parameters
git log --oneline --since=midnight             # what changed today: these files get the fresh line-by-line pass
```

Scratch scripts and dumps go in the session's scratchpad, never the repo. A scratch `.ts` that uses top-level
`await` must be `.mts`, and imports from the repo by absolute path (`/Users/.../apply-smart/server/src/...ts`).

## Each round

Work through every area. Write each finding down as you go: file and line, severity (bug / design / nit), cause,
fix, test.

### 1. Line-by-line read

Read every file in `server/src`, `database/queries` and `scripts`, every line (in later rounds, at least every file
changed since the round before, plus a different area each round). For each block ask:

- **Duplicated or conflicting mechanisms.** Does it redo something handled centrally? Pacing and retries are in
  `ai/llm/client/retries.ts` (`withRetries`) and `jobs/boards/shared/http.ts` (`getJsonRetrying`); Gemini output
  validation is `ai/llm/structured.ts` (`generateStructured` with zod); title normalising is `normaliseTitle`;
  paging is `database/queries/pages.ts` (`allPages`); save retries are `shared/retrySave.ts`; error text is
  `shared/errors.ts`. Is the same rule written twice with different values (batch sizes, cutoffs, time zones, the
  most standard titles per title, entity decoding)?
- **Inconsistent paths.** Are things that should be treated the same actually treated the same: job titles and
  user roles; nightly and on-demand work; generation and embeddings; the seven boards (greenhouse, lever, ashby,
  workday, workable, teamtailor, bamboohr: retries, timeouts, paging, dates, remote, descriptions, shared ids,
  company names, location placing)? List every difference and why it's there.
- **Leftovers.** References to removed tables, columns, steps or features (job embeddings, server search,
  `job_standard_titles`, `name_overrides`, the health report and nightly usage report, `count_linked_jobs`,
  `jobs.created_at`); constants, settings, parameters, exports or branches nothing needs.
- **Small correctness bugs.** Missing `await`; unhandled promises; errors swallowed or hidden; off-by-one; `<` vs
  `<=`; wrong defaults, units (ms vs s), time zones or date maths; unsafe casts hiding nulls; assumptions that only
  hold for one process, board or tier; sequential loops that should be parallel or the reverse; anything growing
  without bound (maps keyed by user or host, retained pg-boss jobs); user-visible values stored as ids, codes,
  placeholders or undecoded entities.

For a read that isn't anchored on your own, give a reviewer agent the diff of today's changes and this checklist,
not your conclusions.

### 2. Try to break the running system

Each item: write a test or a scratch script that tries it, against mocks or throwaway rows.

- **Security.** Auth: every route behind the bearer check, a bad or expired token is 401, Supabase being down is a
  500 not a 401, a user can only reach their own rows (`browserPrivileges.test.ts` covers RLS for browser roles).
  Injection: PostgREST filters go through `inList`; raw SQL only through parameters. SSRF: board ids become hosts
  (BambooHR and Teamtailor subdomains, Workday `host.wdN/site`), Teamtailor's `next_url`, company-name page
  fetches (`jobPageOn` must stay on the board's host). Prompt injection: job text and resumes are wrapped and kept
  to their lines (`oneLine`, `withoutBlockMarkers`); try a description holding "Job 4:" or "---", a title holding
  a newline, a resume asking to change scores. Uploads: wrong magic bytes, 0 bytes, 10 MB + 1, a zip bomb .docx, a
  PDF that loops or eats memory (`extractTextIsolated` caps both).
- **Races and retries.** Two uploads of the same file at once; an upload while a parse runs; a confirm during a
  scoring run (`profileChanged`); account deletion while an upload finishes; two workers finishing the last syncs
  together (`queueTaggingIfSyncsDone`); a worker killed mid-job (heartbeat, then retry); a job processed twice
  (singleton keys, `stately` policies); two companies' boards sharing a job (`sharedJobs.test.ts`), in both orders,
  over several nights. Jobs a board no longer lists are deleted during that company's sync (there is no
  `closed_at`): a shared job dropped first by the company it was last saved under loses its id and matches, which
  the user has accepted.
- **Failure injection.** Gemini 429 per-minute and per-day, 503, a timeout, invalid JSON, a valid JSON answer with
  one malformed item, no candidates; a board 429, 503, 404, HTML instead of JSON, a cut-short body, a 100 KB
  location string; Supabase errors on every save (`retrySave`), and on reads.
- **Time.** The 20-day job age and its grace day around midnight UTC, Sydney daylight saving for the 3am and
  Saturday schedules (`queues.test.ts`), the Pacific-midnight quota reset on both sides of a DST change
  (`dailyQuota.test.ts`), the 1-hour stale-parse cutoff, `last_active_at` within a day, 7- and 30-day title retry
  and forget cutoffs.
- **Data correctness and quality** (what a user sees). Re-place jobs from their stored location text and look for
  any not really in Australia: foreign country or US/Canadian state names, towns only, worldwide sprays, Workday
  sites without a country facet. Company names that are placeholders, labels or undecoded entities. Titles with
  line breaks. Match notes in the "you" voice, free of the banned phrases, eligibility checks only where the job
  asks.

### 3. Database consistency

List everything first, with counts, then clean what the rules allow:

```sql
-- orphans (foreign keys should make these 0)
select count(*) from title_synonyms s where not exists (select 1 from standard_titles t where t.id = s.standard_title_id);
select count(*) from jobs j where not exists (select 1 from companies c where c.id = j.company_id);
select count(*) from job_matches m where not exists (select 1 from jobs j where j.id = m.job_id);
select count(*) from profiles p where not exists (select 1 from auth.users u where u.id = p.id);
select count(*) from storage.objects o where o.bucket_id = 'resumes' and not exists (select 1 from resumes r where r.file_path = o.name);
select count(*) from resumes r where not exists (select 1 from storage.objects o where o.bucket_id = 'resumes' and o.name = r.file_path);
-- inconsistent values
select count(*) from jobs j join companies c on c.id = j.company_id where j.company_name is distinct from c.name;
select count(*) from titles t where unmatched_at is not null and exists (select 1 from title_synonyms s where s.title = t.title);
select count(*) from resumes where parse_status = 'parsing' and uploaded_at < now() - interval '1 hour';
select count(*) from information_schema.columns where table_name = 'jobs' and column_name = 'closed_at';   -- 0: closed jobs aren't kept
-- leftovers
select name, policy from pgboss.queue;                    -- only the queues in QUEUE_SETTINGS, and __pgboss__send-it
select name, cron, timezone from pgboss.schedule;          -- dispatch-job-syncs and discover-companies only
select key from settings;                                  -- only keys the code reads
select relname, indexrelname, idx_scan from pg_stat_user_indexes where schemaname = 'public' order by idx_scan;
```

Also check states and levels hold only valid values, every column is read by code or a SQL function, and every
public function is called.

**Rebuild check**: a database rebuilt from the migrations must match live. Replay every migration into a scratch
schema inside one transaction that is rolled back, with `set local search_path = rebuild, extensions` and
`set local check_function_bodies = off`, then compare the two schemas' columns (type, null, default, generated),
constraints, indexes, functions, function grants, policies, RLS flags, table grants and triggers, with the schema
name stripped. Expect only Supabase's default `service_role` REFERENCES/TRIGGER/TRUNCATE grants on `public` as a
difference.

### 4. Fix, then record

Fix each real bug as in the ground rules. If a fix changes what's stored (location placing, private boards,
company names), re-run the affected companies through the real `ingestCompany` from a scratch script, compare their
jobs before and after by company and title (Workday paths change when a job is reposted, and jobs age out at 20
days, so expect some churn), and repeat until the scan finds none left.

A round is **clean** when every area above was covered and nothing worth fixing turned up (design notes don't
count). Record each round: start and end time, areas covered, findings, fixes with their commits.

## Finish

Typecheck and every test pass, `--noUnusedLocals --noUnusedParameters` is clean, no scratch files in the repo
(`git status --ignored`), everything pushed. Report: whether it stopped on two clean rounds or the time limit, every
finding (file, line, severity, cause, fix, test), design choices left for the user, anything left unapplied, and
every commit.
