# Apply Smart

Apply Smart ranks Australian job openings against your resume. Upload a PDF or DOCX, confirm the roles Gemini reads
from it, and every night the pipeline pulls fresh openings straight from company job boards, finds the ones closest to
your roles by embedding, and scores each one against your resume with a short note on why.

<img alt="Architecture: resume upload, nightly job sync, embedding match and scoring" src=".github/architecture.svg" />

## Stack

| Part | Built with |
| --- | --- |
| `frontend/` | React 19, Vite, TypeScript, Supabase Auth (email codes and Google). Vitest and Playwright. |
| `server/` | Node, Hono API, a pg-boss worker for the nightly pipeline, Gemini for parsing, embeddings and scoring, Zod. |
| `database/` | Supabase Postgres with pgvector: SQL migrations and the typed queries the server uses. |
| `config/` | Prettier, shared by every package. |

## How it works

- **Resumes.** The API stores the upload, extracts its text and asks Gemini for the candidate's roles, state and level.
  Once confirmed, the roles are embedded.
- **Jobs.** At 3am Sydney time the worker syncs every known company from 14 job-board providers (Greenhouse, Lever,
  Workday, SmartRecruiters and others), keeps Australian openings still listed, removes duplicates and deletes closed
  jobs. Each Saturday it discovers new companies from Common Crawl and keeps those with an Australian opening.
- **Matching.** Titles are embedded once and shared between jobs. For each active user, the nearest unscored jobs are
  sent to Gemini in batches, validated with Zod and saved with a score and notes. The app polls for them as they land.

## Run it locally

Needs Node 24 or later and a Supabase project with the migrations in `database/migrations/` applied, in order.

```sh
cp server/.env.example server/.env        # Supabase URL and service key, DATABASE_URL, Gemini key and model
cp frontend/.env.example frontend/.env    # Supabase URL and publishable key

(cd database && npm install)
(cd server && npm install && npm run api)     # API on :3001
(cd server && npm run worker)                 # pipeline and scoring
(cd frontend && npm install && npm run dev)   # app on :5173, proxies /api to the API
```

In Supabase Auth, list the site's origin and `http://localhost:5173` under Redirect URLs, and make the Magic Link email
template show `{{ .Token }}`: the app signs in with the 6-digit code. Google sign-in appears once the Google provider is
turned on. Each `.env.example` documents every variable. The service-role key stays in `server/.env`; nothing in
`frontend/.env` is secret, since it is built into the bundle.

Useful server commands, from `server/scripts/`: `npm run pipeline:run` and `npm run discover:run` queue the nightly or
weekly run now, and `npm run regrade` scores the test personas in `server/src/test-resumes/personas/` against live jobs,
as throwaway users, to check scoring quality after a prompt change.

## Tests

| Command | Where | What |
| --- | --- | --- |
| `npm test` | `server/` | Unit tests with `node:test`. The SQL tests run against `DATABASE_URL`. |
| `npm test` | `frontend/` | Component and unit tests with Vitest and Testing Library. |
| `npm run e2e:clickthrough` | `frontend/` | Every control and page against a mocked API, at phone, tablet and desktop widths. |
| `npm run e2e` | `frontend/` | Also the real journey: sign in, upload, confirm, apply, edit and delete. Needs the API, the worker and `server/.env`; it creates and deletes a throwaway user in that Supabase project. |
| `npm run typecheck` | `server/`, `frontend/` | `tsc --noEmit` |
| `npm run format:check` | `config/` | Prettier over every package. |

## Layout

```
frontend/   src/pages, src/features (auth, jobs, upload, profile), src/components, src/api, e2e/
server/     src/api, src/worker, src/jobs, src/matching, src/resumes, src/ai and others; scripts/ for manual runs
database/   migrations/, queries/, client.ts
config/     Prettier
```

Tests sit in a `tests/` folder beside the code they cover on the server, and next to the file in the frontend.
