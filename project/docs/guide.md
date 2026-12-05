# ApplyAhead: the guide

Every night ApplyAhead reads the job ads on Australian employers' own career sites, and scores each one against each
user's profile, so their best options are waiting before anyone else has seen them. A visitor browses every open job;
a signed-in user uploads a resume, confirms the profile read from it, and gets a shortlist (Yours) with a score out of
100 on every job.

## Folders

```
README.md      the architecture, as a diagram
project/       everything that isn't one package's code
  package.json   tooling: npm ci here installs every package; format, typecheck, test, the local Supabase stack
  env/           server/ and frontend/: .env.example (every key) and the untracked .env.local / .env.production
  supabase/      the local Supabase stack (config.jsonc; OAuth keys in the untracked .env.local)
  certs/         the production database's CA certificate
  docs/          this guide, api-contract.md (the frontend <-> server shapes), design/ (the prototype)
  .prettierrc.json, .prettierignore
database/      migrations (SQL, applied in order) and the queries both the API and the worker use
server/        API (Hono), worker (pg-boss), scripts (migrate, calibrate, queueRun, regradePersonas)
  config/        tsconfig.json
  src/           api, worker, jobs (boards, ingest, discovery, logos), resumes, matching, ai, maintenance, shared;
                 each folder's tests in its tests/ folder
frontend/      React + Vite app; index.html, public/
  config/        vite, playwright, perf, tsconfig.json
  src/           the app; each folder's unit tests in its tests/ folder
  tests/         e2e/ (Playwright), perf/ (Lighthouse and timing), support/ (vitest setup and helpers)
```

Each package (database, server, frontend, project) has its own package.json, lockfile and node_modules.

## Set up

Node 24, Docker (Colima's `applysmart` profile here), the Supabase CLI.

```sh
cd project && npm ci && cd ..            # prettier here, then every package (database, server, frontend)
npm run supabase:start --prefix project  # the local Supabase stack (project/supabase)
cp project/env/server/.env.example project/env/server/.env.local      # fill in from supabase:status and a Gemini key
cp project/env/frontend/.env.example project/env/frontend/.env.local
npm run migrate --prefix server          # database/migrations, in order
```

`APP_ENV` picks the server's env file: `.env.local` unless `APP_ENV=production`. Anything but production must point at
127.0.0.1 or localhost, or the API, worker, scripts, tests and Vite refuse to start.

## Commands

Run each from the repo root with `--prefix <folder>`, or from inside the folder without it.

| Folder | Command | What it does |
| --- | --- | --- |
| server | `npm run dev` | API on :3001 and the worker (`WORKER_SCHEDULES=off` keeps the nightly runs from starting) |
| server | `npm run dev:mock` | the same with Gemini mocked (`GEMINI_MOCK_GENERATE_MS`, faults from `server/data/gemini-faults.json`) |
| frontend | `npm run dev` | the app on :5173, `/api` proxied to :3001 |
| project | `npm test` | every unit test (server: node:test, frontend: vitest) |
| project | `npm run typecheck`, `npm run format:check` | TypeScript and Prettier (the lint) |
| frontend | `npm run e2e` | Playwright: the mocked click-through, axe at every size, messy data, and the journey (needs the server's `npm run dev`) |
| frontend | `npm run e2e:uploads` | 50 uploads at once and a 429 failover, against the server's `dev:mock` |
| frontend | `npm run perf` | Lighthouse and timing budgets (FCP < 1.5s, TTI < 2.5s, CLS < 0.05, tab and search < 100ms) |
| server | `npm run calibrate` | checks the match model against the frozen labels; `-- --retrain [--save]` refits it on them, `-- --with-feedback [--save]` on them and real users' behaviour |
| server | `npm run e2e:retrain` | retraining with feedback end to end, on 50 seeded users: honest feedback runs, upside-down feedback is refused |
| server | `npm run pipeline:run` | queues tonight's run now (also `discover:run`, `scoring:run`, `logos:run`) |
| server | `npm run regrade` | parses and scores the persona resumes, for a look at real output |

## API (`/api/v1`, shapes in api-contract.md)

| Route | |
| --- | --- |
| `GET /jobs?limit&cursor&q` | the visitor feed, newest first; the first page is prebuilt and cached (60s, stale for 600s) |
| `GET /stats` | open jobs and employers, for the How page |
| `POST /resume`, `GET /resume` | upload a PDF or DOCX (10 MB, 5 a day) and follow its parse |
| `GET /profile`, `POST /profile/confirm` | the confirmed profile; confirming saves it and rescores when it changed |
| `GET /matches?view=yours\|applied`, `GET /matches/others` | Yours, Applied, and More roles (every other open job) |
| `GET /matches/stream` | a scoring run, live: progress, the matches as they're saved (best 30 first), done or failed |
| `POST`, `DELETE /matches/:jobId/applied` | Apply, and Undo or Move back, on any open job; each is recorded for retraining |
| `POST /matches/seen` | the jobs of Yours the user has just seen, up to 50 at once, for retraining |

Every signed-in route takes a Supabase access token from Google or Microsoft sign-in. Each route has a per-user rate
limit and the API one per address.

## How it works

**Weekly discovery** (Saturday 10am): searches the newest Common Crawl index for companies' career sites on the job
boards ApplyAhead reads, and saves the new ones. Saving is idempotent, so nothing is stored about the last crawl.

**Nightly sync** (3am Sydney): each company's board (Ashby, BambooHR, Greenhouse, JobAdder, Lever, Oracle, PageUp,
Rippling, SmartRecruiters, Teamtailor, Workable, Workday) is fetched politely, as robots.txt allows, plus Prosple's
graduate jobs and internships when `PROSPLE_CLIENT_ID` and `PROSPLE_CLIENT_SECRET` are set. Ads are fetched one by one
where the list lacks them. Only Australian jobs with a title and a link are kept; a job the board stops listing is closed.

**Save and embed**: an unchanged job (same content hash) is skipped. A new or changed one is read for its facts
(level, stage, credentials), pay (`pay.ts`: "$78k–$85k", "$40/hr"), work mode and job type, and its title is tidied. It
is saved with its summary and ad embeddings, or given another job's when the content is the same. A job listed on
two boards is kept once. Bumping `READ_VERSION` (jobContent.ts) re-saves every job on the next sync.

**After the syncs**: `embed-jobs` embeds whatever failed to embed, `cleanse-data` tidies company names, removes
companies that failed too many nights in a row and deletes feedback not updated in 90 days, then
`dispatch-match-scoring` scores every user active in the last 14 days.

**Scoring** is SQL with no AI call: each open job's summary similarity to the user's role summaries, its ad's to their
profile, and rule-based signals (level, stage, field, title words), weighed by the trained model in
`server/src/matching/weights.ts`. Yours is every job scoring 30 or more, topped up to 250 with the next best. A run
saves the best 30 first, then the rest, and tells the API through Postgres NOTIFY, which streams them to the page.

**Profiles**: a resume is parsed by Gemini (the only generation call) into a profile the user confirms. Confirming
embeds any role summary not seen before (`role_summaries`, shared by every user with it) and the profile, then queues a
scoring run when the roles, level, education, experience or projects changed. A user's roles live in
`user_role_summaries`, as they typed them.

**Parsing many at once**: the worker parses up to 50 resumes at once, reading each file in one of 8 warm, memory-capped
reader threads. Gemini requests wait in one fair line (150 a minute, 60 in flight, new uploads first). A 429 is retried
once, then asked of `GEMINI_FALLBACK_MODEL` with the same instruction and validation; if that refuses too, the user is
asked to upload again.

**Feedback** (`user_job_feedback`, one row per user and job, updated in place): a job in the top 20 of Yours that is at
least half on screen for 800ms counts as seen, once a session; the page keeps them in memory and sends them in one
request every 15 seconds, on leaving Yours and when the page is hidden. Apply records 1, and Undo or Move back -1, in
the same request that moves the job. The database works out each job's place in Yours itself and keeps the best one.
Nothing about the user but their id is kept, and only the API writes it.

**Logos** (monthly, the 1st at 5am): each company's icon from its own site, as a 96x96 WebP on white, cached for a
year. A company without one shows its initial.

**What users see**: visitors get the newest jobs, keyword search (every word must match a title or company) and a See
score prompt. Signed-in users get Yours (by score), More roles and Applied. Apply opens the job's page and moves it to
Applied at once; Undo and Move back are instant too, and put things back with a calm message if the server says no.

## The match model

`npm run calibrate --prefix server` scores the 14 labelled calibration profiles (`server/src/test-resumes/calibration`) with
the live model and checks the order against frozen labels: Q1 (beats the old formula on TEST), Q8 and D1 must pass.
`-- --retrain` refits the weights by cross-validation on the training splits; `--save` writes the next version to
`weights.ts` only when it beats the live model, so a new model ships as a normal code change. Version 5 (2026-12-05)
has TEST loss 0.169 against version 4's 0.155, the trade made to drop title embeddings.

`-- --with-feedback` adds real users' behaviour to the same fit: applied and kept is GOOD (counting more the further
down Yours it was, up to 3x), taken back is BAD, and seen in two sessions near the top without applying is a weak BAD.
Accounts under a day old, bursts of applies and anything past 25 labels a user are ignored, and only users with a GOOD
and a BAD count. It trains on the calibration labels and the oldest 80% of feedback, keeps every weight within 20% of the
live model's, and `--save` writes the next version only if it's no worse on the newest 20% of feedback, on TEST, and
in cross-validation (as `--retrain` requires).
Run it against production (`APP_ENV=production npm run calibrate --prefix server -- --with-feedback`) once a month or so; it
says when there isn't enough yet (300 applies and take-backs from 50 users since the live model was trained) and stops.
With `--save`, commit `weights.ts` and deploy.

## Production

Set `APP_ENV=production` with `project/env/server/.env.production` and `project/env/frontend/.env.production`
(applyahead.com.au). Back up the database before migrating; then `npm run migrate --prefix server -- --env production`
(migrate takes `--env`, not `APP_ENV`), run one API and one worker, and serve `frontend/dist`. Production's
`DATABASE_URL` is Supabase's session pooler, which lets 15 clients in at once: the worker holds up to 10 and the API 3
(`server/src/worker/queues.ts`), so stop a second worker or API before starting another, or raise the pool size in
Supabase's database settings.
