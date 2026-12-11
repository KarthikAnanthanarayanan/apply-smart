<img alt="Apply Smart architecture, every row left to right: weekly discovery, nightly dispatch, the 13 sync queues and their workers, every sync job's steps, after the syncs, nightly recalibration, sign in, resume upload and parse, profile, scoring, signed-in and signed-out requests, board request rules, Gemini limits, worker process and database connections" src="project/config/architecture.svg" />

## Layout

Unit tests sit in a `tests/` folder beside the code they test.

```
project/                     tooling for the whole repo: npm scripts (format, typecheck, test, supabase:*)
  certs/                     the production database's CA certificate
  config/                    prettier, the local Supabase config, the architecture diagram
    env/{server,frontend}/   .env.example (and the untracked .env.local / .env.production)
database/                    the Supabase client and env loading, shared by the server's code
  migrations/                the schema, one numbered SQL file per change
  queries/                   every Supabase API query, one file per table or area
server/
  project/config/            the server's tsconfig
  src/
    ai/
      embeddings/            embedding jobs, summaries and titles, and the texts they're made from
      llm/                   structured Gemini output for callers
        client/              the Gemini client: requests, pacing, daily quota, retries, errors
    api/                     the HTTP API: app, entry point, scoring stream
      middleware/            sign-in check and rate limits
      routes/                the route handlers
    jobs/                    job data: what's shared between its folders (metadata, company names, job cards)
      boards/                one fetcher per job board, and fetchJobs, which picks one
        shared/              what the boards share: requests, politeGet, turn-taking, HTML and company names
      discovery/             finding new companies' boards
      ingest/                a company's nightly sync: reading, cleaning and saving its jobs
      location/              reading a job's place, and showing it on a card
      search/                the job feed and its filters
    maintenance/             commands run by hand (migrate, retrain, reread) and the worker's data cleanse
    matching/                scoring jobs for a user, the match model and learning it from users
    resumes/                 uploading and parsing a resume, and the profile made from it
    shared/                  what every area uses: settings, the database pool, errors, time and text helpers
    worker/                  the background worker and its pg-boss queues and schedules
frontend/
  project/                   index.html and the Vite root
    config/                  Vite, TypeScript and Playwright config
    public/                  static files served as they are
    tests/                   e2e journey and test setup
  src/                       App.tsx (routes, state, layout) and main.tsx
    api/                     the server API's client and types
    components/              icons and the hero artwork
    features/
      auth/                  sign-in and returning after it
      jobs/                  job cards, filters, the scoring banner, headlines, the visitor's Applied list
      profile/               the profile draft and fields, resume types and the parsing dialog
    lib/                     helpers several parts use: auth client, config, format, motion, router, storage, effects
    pages/                   one component per page, loaded when it's opened
    site/                    build-time site files (robots.txt, sitemap) and the local-only URL guard
    styles/                  design tokens and the app's CSS
```
