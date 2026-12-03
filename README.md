# Apply Smart

Apply Smart ranks Australian job openings against your resume. Upload a PDF or DOCX, confirm the roles Gemini reads
from it, and every night the pipeline pulls fresh openings straight from company job boards, finds the ones closest to
your roles by embedding, and scores each one against your resume with a short note on why.

<img alt="Architecture: resume upload, nightly job sync, embedding match and scoring" src="config/architecture.svg" />

## Stack

| Part | Built with |
| --- | --- |
| `frontend/` | React 19, Vite, TypeScript, Supabase Auth (email codes and Google). Vitest and Playwright. |
| `server/` | Node, Hono API, a pg-boss worker for the nightly pipeline, Gemini for parsing, embeddings and scoring, Zod. |
| `database/` | Supabase Postgres with pgvector: SQL migrations and the typed queries the server uses. |
| `config/` | Prettier, shared by every package; the local Supabase config; the architecture diagram. |

## How it works

- **Resumes.** The API stores the upload, extracts its text and asks Gemini for the candidate's roles, state and level.
  Once confirmed, the roles are embedded.
- **Jobs.** At 3am Sydney time the worker syncs every known company from 14 job-board providers (Greenhouse, Lever,
  Workday, SmartRecruiters and others), keeps Australian openings still listed, removes duplicates and deletes closed
  jobs. Each Saturday it discovers new companies from Common Crawl and keeps those with an Australian opening.
- **Matching.** Titles are embedded once and shared between jobs. For each active user, the nearest unscored jobs are
  sent to Gemini in batches, validated with Zod and saved with a score and notes. The app polls for them as they land.

## Run it locally

Development and tests run against a local Supabase in Docker, never production. Needs Node 24 or later, the Supabase
CLI and Colima. The local stack runs in its own Colima VM, `applysmart`, so it never competes with other containers:

```sh
colima start --profile applysmart --memory 8 --cpu 2   # start the VM
colima stop --profile applysmart                       # stop it when done
```

From `config/`, these run the Supabase CLI against that VM (`DOCKER_CONTEXT=colima-applysmart`), leaving the global
Docker context alone:

```sh
npm run supabase:start    # API :54321, Studio :54323, email inbox :54324, Postgres :54322
npm run supabase:stop
npm run supabase:status   # URLs and local keys
```

`config/supabase/config.jsonc` leaves out Realtime, Edge Functions and Analytics, which the app doesn't use.

Each package has two env files, both gitignored: `.env.local` (the local Supabase, the default) and `.env.production`
(production, for deploys and real use only). `server/.env.example` and `frontend/.env.example` document every variable.

```sh
(cd database && npm install)
(cd server && npm install && npm run dev)      # API on :3001 and the worker, against local (dev:local)
(cd frontend && npm install && npm run dev)    # app on :5173 against local, proxies /api to the API
```

`npm run dev:prod` in `server/` and `frontend/` runs against production instead; the server picks its env file from
`APP_ENV` (`local` unless set to `production`). The worker calls the real Gemini API in either case, so `.env.local`
sets `WORKER_SCHEDULES=off`: locally the 3am and Saturday runs only start when queued by hand.

Migrations: `npm run migrate` in `server/` applies the files in `database/migrations/` that
`migrations.schema_migrations` hasn't recorded, in order, each in its own transaction. Add `-- --env production` for
production and `--dry-run` to list them first. Production connects through the session pooler with `sslmode=verify-full`
against Supabase's root CA in `server/certs/prod-ca.crt`.

Locally, sign-in codes land in the email inbox at http://127.0.0.1:54324. In production's Supabase Auth, list the site's
origin under Redirect URLs, and make the Magic Link email template show `{{ .Token }}`: the app signs in with the
6-digit code. Google sign-in appears once the Google provider is turned on. The service-role key stays in the server's
env files; nothing in the frontend's is secret, since it is built into the bundle.

Useful server commands, from `server/scripts/`: `npm run pipeline:run` and `npm run discover:run` queue the nightly or
weekly run now, and `npm run regrade` scores the test personas in `server/src/test-resumes/personas/` against live jobs,
as throwaway users, to check scoring quality after a prompt change.

## Tests

| Command | Where | What |
| --- | --- | --- |
| `npm test` | `server/` | Unit tests with `node:test`. The SQL tests run against the local Supabase (`server/.env.local`). |
| `npm test` | `frontend/` | Component and unit tests with Vitest and Testing Library. |
| `npm run e2e:clickthrough` | `frontend/` | Every control and page against a mocked API, at phone, tablet and desktop widths. |
| `npm run e2e` | `frontend/` | Also the real journey: sign in, upload, confirm, apply, edit and delete. Needs the API and the worker; it creates and deletes a throwaway user in the Supabase they use. |
| `npm run typecheck` | `server/`, `frontend/` | `tsc --noEmit` |
| `npm run format:check` | `config/` | Prettier over every package. |

## Layout

```
frontend/   src/pages, src/features (auth, jobs, upload, profile), src/components, src/api, e2e/
server/     src/api, src/worker, src/jobs, src/matching, src/resumes, src/ai and others; scripts/ for manual runs; certs/
database/   migrations/, queries/, client.ts, env.ts
config/     Prettier, supabase/ (local Supabase config), architecture.svg
```

Tests sit in a `tests/` folder beside the code they cover on the server, and next to the file in the frontend.
