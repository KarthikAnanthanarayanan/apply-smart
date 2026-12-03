# Apply Smart

```mermaid
flowchart TB
  %% ============ BROWSER ============
  subgraph BROWSER["Browser: frontend/ (React 19, Vite, TypeScript SPA on :5173 or the production origin)"]
    direction TB
    subgraph PAGES["Pages (lib/router.ts, View Transitions API slide between pages)"]
      P_JOBS["JobsPage<br/>visitor feed: GET /jobs, keyword search ?q=, infinite scroll<br/>signed in: tabs Yours (score 60+) / More roles (under 60) / Clicked<br/>JobCard + ScoreRing, reasons and checks, 'new' badge on the 20 newest"]
      P_ADD["AddProfilePage<br/>drop a PDF or DOCX, checked in the browser (type, 10 MB)<br/>ParsingDialog polls GET /resume until ready or failed"]
      P_PROFILE["ProfilePage<br/>confirm or edit roles, level, education, experience, projects<br/>form drafts parse degree / institution / year and date ranges, delete account"]
      P_STATIC["HowPage, PrivacyPage, Header (Add your profile menu, avatar), SiteFooter, Toasts"]
    end
    subgraph AUTHUI["Sign-in (features/auth)"]
      SIGNIN["SignInDialog<br/>1. email: signInWithOtp, then verifyOtp with the 6-digit code<br/>2. Google: signInWithOAuth, redirect back to window.location.origin"]
      SESSION["useSession: supabase-js session in localStorage<br/>getSession + onAuthStateChange, auto token refresh, signOut"]
    end
    APICLIENT["api/client.ts: fetch /api/v1 with Authorization: Bearer access token<br/>errors become ApiError with status, and Retry-After seconds on 429"]
    LIVE["useLiveScoring: Realtime channel job_matches:userId<br/>postgres_changes on job_matches filtered by user_id<br/>new matches queued and released best first, about every 650 ms"]
    VCLICK["Visitor Clicked list: jobs opened with Apply, in localStorage"]
    FSENTRY["@sentry/browser when VITE_SENTRY_DSN is set"]
    SITEFILES["Build time: robots.txt, sitemap.xml, canonical link and preview image from VITE_SITE_URL"]
  end

  %% ============ SUPABASE ============
  subgraph SUPA["Supabase: local Docker stack (config/supabase) or production project apply-smart-prod"]
    direction TB
    KONG["Kong gateway<br/>local http://127.0.0.1:54321, prod https://bedlvluaoniibejbqqaj.supabase.co<br/>publishable key in the browser, secret key on the server only"]
    subgraph GOTRUE["Auth (GoTrue)"]
      OTP["Email one-time code<br/>Magic Link template shows {{ .Token }}<br/>local: delivered to Mailpit inbox :54324"]
      GOOGLE["Google OAuth provider<br/>Site URL + Redirect URLs allow-list (localhost:5173 locally)"]
      JWT["Issues access JWT + refresh token<br/>auth.users, identities, sessions, refresh_tokens, one_time_tokens"]
    end
    REALTIME["Realtime<br/>publication supabase_realtime: public.job_matches"]
    STORAGE["Storage bucket resumes<br/>private, 10 MB, application/pdf + .docx<br/>path userId/sha256.ext"]
    STUDIO["Studio :54323 and pg-meta (local admin UI)"]
    subgraph PG["Postgres 17 + pgvector (extensions schema)"]
      direction TB
      subgraph TABLES["public tables, RLS on every one (browser roles may only select their own rows)"]
        T_COMP["companies<br/>id, name, job_board (14 kinds), company_board_id,<br/>last_au_job_at, fetch_failures, intermediary"]
        T_JOBS["jobs<br/>id, company_id, board_job_id, duplicate_key (unique), title, city, state,<br/>apply_url, raw_data jsonb, last_updated, company_name, content_hash,<br/>work_mode, employment_type, posted_at, title_embedding vector(768) storage plain<br/>index on normalised title"]
        T_MATCH["job_matches (user_id, job_id)<br/>match_score 0-100, gemini_reasons[], gemini_checks[], scored_at,<br/>applied_at, profile_hash, matched_title"]
        T_PROF["profiles (id = auth.users.id, cascade)<br/>wanted_roles[], level, education, experience, projects,<br/>last_active_at, profile_hash, last_scoring_ok, rescore_day, rescore_count"]
        T_RES["resumes<br/>user_id, file_path, file_hash, gemini_profile jsonb, uploaded_at,<br/>parse_status parsing / ready / failed, parse_error"]
        T_CUST["custom_titles<br/>title (normalised, pk), embedding vector(768), created_at"]
        T_SET["settings (key, value jsonb)"]
      end
      subgraph FUNCS["SQL functions (service_role) and trigger"]
        F_FEED["feed_jobs, feed_count, fresh_job_ids<br/>keyword filter, intermediaries left out, newest first"]
        F_LIST["list_matches, match_view_counts<br/>views open / yours / more / applied, keyset cursors"]
        F_CAND["title_candidates<br/>cosine similarity of title embeddings, unscored jobs only"]
        F_REM["remove_title_matches, stale_matches, claim_rescore_run, fill_matched_titles"]
        F_EMB["normalise_title, unembedded_job_titles, save_job_title_embeddings<br/>trigger jobs_title_embedding: a new job copies the embedding of a job with the same title"]
        F_ACT["touch_last_active (at most once a day)"]
      end
      PGBOSS["pgboss schema: queues, jobs (partitioned), schedules, singleton keys"]
      MIG["migrations.schema_migrations: filenames 0001 to 0068 applied"]
    end
  end

  %% ============ API ============
  subgraph API["API: server/src/api (Hono on Node 24, :3001, prefix /api/v1)"]
    direction TB
    MW1["secureHeaders: CSP default-src 'none', frame-ancestors 'none', X-Frame-Options DENY<br/>CORS only for CORS_ORIGINS; client address from socket or TRUSTED_PROXY_HOPS"]
    HEALTH["GET /health and /api/v1/health"]
    subgraph PUBLIC["Public routes (rate limited per client address)"]
      R_JOBS["GET /jobs: feed page + total, 120 a minute"]
      R_STATS["GET /stats: 60 a minute"]
    end
    MW2["Signed-in routes<br/>600 requests a minute per address, then Bearer token checked with Supabase Auth getUser<br/>no or bad token: 401; Auth down: 500"]
    MW3["recordActivity: touch_last_active at most daily per user<br/>runOnDemand: this user's Gemini calls go ahead of background work"]
    subgraph PRIVATE["Signed-in routes"]
      R_RES["POST /resume: 10 an hour, 10 MB body, magic bytes %PDF- or PK zip<br/>GET /resume: parse status, 120 a minute"]
      R_PROF["GET /profile, 120 a minute<br/>POST /profile/confirm: 20 an hour, Zod validated"]
      R_MATCH["GET /matches and /matches/others: 120 a minute<br/>POST and DELETE /matches/:jobId/applied"]
      R_ACC["DELETE /account: 5 an hour<br/>1. resume files in storage 2. queued parse and score jobs<br/>3. job_matches, resumes, profiles rows 4. the Auth user (admin.deleteUser)<br/>5. one more sweep of files and jobs from a late upload"]
    end
    ERR["notFound 404 JSON, onError 500 JSON + Sentry"]
  end

  %% ============ WORKER ============
  subgraph WORKER["Worker: server/src/worker (pg-boss, one process)"]
    direction TB
    SCHED["Schedules, Australia/Sydney<br/>3am daily: dispatch-job-syncs<br/>Saturday 10am: discover-companies<br/>WORKER_SCHEDULES=off locally: only queued by hand"]
    Q_DISPATCH["dispatch-job-syncs<br/>loads every company, queues one job per company<br/>into its board's queue, singleton company:id"]
    Q_SYNC["sync-{board}-jobs x14<br/>greenhouse, lever, ashby, workday, workable, teamtailor, bamboohr,<br/>recruitee, breezy, pinpoint, personio, smartrecruiters, rippling, jobadder<br/>per-board concurrency, one company per host at a time"]
    Q_EMBED["embed-job-titles<br/>titles no job has an embedding for, each embedded once"]
    Q_CLEANSE["cleanse-data<br/>deletes companies failing too many nights or with no Australian job lately<br/>re-flags intermediaries (recruiters) by name"]
    Q_DSCORE["dispatch-match-scoring<br/>users with roles and a level, active within ACTIVE_USER_DAYS (14)<br/>skipped while Gemini's daily quota is used up"]
    Q_SCORE["score-matches<br/>nightly priority, or on demand priority 10 after a save (60 s debounce)<br/>on-demand re-scores of stale matches: 3 a day per user"]
    Q_PARSE["parse-resume<br/>on demand, ahead of nightly work"]
    Q_DISC["discover-companies"]
    QSET["Each queue: retry limit, expiry, heartbeat 120 s, exclusive / singleton / stately policy<br/>graceful stop on SIGINT and SIGTERM"]
  end

  %% ============ PIPELINE DETAIL ============
  subgraph INGEST["Ingest one company (jobs/ingest, jobs/boards, jobs/location)"]
    direction TB
    I1["Fetch the board's public API, paced per board host, retries with backoff"]
    I2["Keep Australian openings: location normalised to city + state<br/>(all-the-cities, iso3166-2), remote and hybrid read from location text"]
    I3["Drop ads that aren't openings; read work_mode, employment_type, posted_at"]
    I4["Company renamed from placeholder; duplicate_key removes cross-posts<br/>(an aggregator's copy yields to the company's own posting)"]
    I5["content_hash: only changed rows are written; closed jobs deleted<br/>last_au_job_at stamped, fetch_failures counted"]
    I6["New titles: trigger copies an existing embedding, else embedded now"]
  end

  subgraph DISC["Discovery (jobs/discovery)"]
    D1["Common Crawl newest snapshot index (CC-MAIN-...)<br/>search each board domain's captured URLs, paced, backs off on 503 / 429"]
    D2["Read board ids from URLs, skip the boards' own sites"]
    D3["Verify each candidate by fetching its jobs; keep those with an Australian opening"]
  end

  subgraph PARSE["Resume parsing (server/src/resumes)"]
    direction TB
    U1["Upload: file stored, resumes row parsing, job queued; an older upload is superseded"]
    U2["Extract text in a worker thread: 256 MB heap, 30 s, at most 20 PDF pages,<br/>DOCX zip-bomb caps, 30,000 characters (pdf-parse, mammoth)"]
    U3["Gemini structured output validated with Zod:<br/>roles, level, education, experience, projects, summary (asked again if it names the person)"]
    U4["gemini_profile saved, parse_status ready or failed with parse_error"]
  end

  subgraph CONFIRM["Confirm profile (resumes/confirmProfile.ts)"]
    C1["Roles normalised (trim, collapse spaces, lower case), profile_hash of level + details"]
    C2["New titles embedded into custom_titles, shared by every user"]
    C3["Removed roles: their unapplied matches deleted or moved to a remaining title"]
    C4["Queue score-matches: first confirm, new roles or failed last run now; edited details after 60 s"]
  end

  subgraph MATCH["Matching and scoring (server/src/matching)"]
    direction TB
    M1["Each title takes every unscored job at least 0.75 similar;<br/>below its share of 250 candidates the cut-off drops in 0.05 steps"]
    M2["Postings with the same scoring key are scored once"]
    M3["Batches of 50 jobs to Gemini with the resume details:<br/>score in bands with caps, reasons and checks per job"]
    M4["Tie-break: up to 4 points for requirements the notes show are met, never past a band or cap"]
    M5["Upsert job_matches with profile_hash + matched_title; last_scoring_ok saved"]
  end

  %% ============ GEMINI ============
  subgraph GEMINI["Google Gemini API (paid key, server only)"]
    G_GEN["GEMINI_MODEL, e.g. gemini-3.1-flash-lite<br/>thinking minimal, JSON response schema"]
    G_EMB["gemini-embedding-2, 768 dimensions<br/>text: task: search result | query: title"]
    G_PACE["Client pacing: per-minute limits with 20% kept for on-demand,<br/>12 requests in flight (2 kept for on-demand), 4 attempts on 429 / 503 from 2 s,<br/>daily quota exhausted: paused until midnight Pacific time"]
  end

  subgraph BOARDS["Job board APIs (public, no keys)"]
    B_ALL["Greenhouse, Lever, Ashby, Workday, Workable, Teamtailor, BambooHR,<br/>Recruitee, Breezy, Pinpoint, Personio, SmartRecruiters, Rippling, JobAdder"]
  end
  CC["Common Crawl index server"]
  SENTRY["Sentry (optional): SENTRY_DSN for API and worker, VITE_SENTRY_DSN for the browser<br/>environment local or production"]

  %% ============ ENVIRONMENTS AND TOOLING ============
  subgraph ENV["Environments and configuration"]
    direction TB
    E_APP["APP_ENV (local unless production) picks server/.env.local or server/.env.production<br/>database/env.ts loads it for the API, worker, scripts and tests"]
    E_FE["frontend/.env.local (vite dev) and .env.production (vite build, dev:prod)<br/>VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_SENTRY_ENVIRONMENT"]
    E_SRV["server env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL, GEMINI_API_KEY,<br/>GEMINI_MODEL, SENTRY_ENVIRONMENT, WORKER_SCHEDULES, optional limits and CORS"]
    E_LOCAL["Local: Colima VM 'applysmart' (8 GiB, 2 CPUs), DOCKER_CONTEXT=colima-applysmart<br/>Postgres 127.0.0.1:54322, Realtime on; analytics, vector, edge functions, imgproxy off"]
    E_PROD["Production DB: session pooler aws-1-ap-southeast-2.pooler.supabase.com:5432<br/>sslmode=verify-full against server/certs/prod-ca.crt (Supabase Root 2021 CA)"]
  end

  subgraph TOOLS["Commands"]
    direction TB
    K_CFG["config/: npm run supabase:start | supabase:stop | supabase:status, format, format:check (Prettier)<br/>colima start --profile applysmart | colima stop --profile applysmart"]
    K_SRV["server/: npm run dev (local API + worker) | dev:prod | api | worker<br/>migrate [-- --env production] [--dry-run] | pipeline:run | discover:run<br/>test (node:test, SQL tests on local) | typecheck | regrade (test personas) | backfill:metadata | backfill:title-embeddings"]
    K_FE["frontend/: npm run dev (local) | dev:prod | build | preview | test (Vitest) | e2e | e2e:clickthrough (Playwright) | typecheck"]
    K_DB["database/: migrations/0001-0068 SQL, queries/ (typed supabase-js calls), client.ts, env.ts"]
  end

  %% ============ FLOWS ============
  SIGNIN -- "email code / OAuth redirect" --> KONG
  KONG --> OTP & GOOGLE
  OTP & GOOGLE --> JWT
  JWT -- "session" --> SESSION
  SESSION -- "access token" --> APICLIENT
  LIVE <-->|websocket| REALTIME
  T_MATCH -. "row changes" .-> REALTIME
  P_JOBS & P_ADD & P_PROFILE --> APICLIENT
  P_JOBS --- VCLICK
  APICLIENT -- "dev: Vite proxy /api to :3001" --> MW1
  MW1 --> HEALTH
  MW1 --> PUBLIC
  MW1 --> MW2 --> MW3 --> PRIVATE
  MW2 -- "getUser(token)" --> JWT
  PRIVATE --> ERR
  R_JOBS & R_STATS --> F_FEED
  R_MATCH --> F_LIST
  MW3 --> F_ACT
  R_RES -- "store file" --> STORAGE
  R_RES -- "send parse-resume" --> PGBOSS
  R_PROF --> CONFIRM
  R_ACC --> STORAGE & PGBOSS & JWT
  C2 --> G_EMB
  C2 --> T_CUST
  C3 --> F_REM
  C4 --> PGBOSS

  PGBOSS <--> WORKER
  SCHED --> Q_DISPATCH --> Q_SYNC --> Q_EMBED --> Q_CLEANSE --> Q_DSCORE --> Q_SCORE
  SCHED --> Q_DISC
  Q_SYNC --> INGEST
  I1 --> I2 --> I3 --> I4 --> I5 --> I6
  I1 --> B_ALL
  I5 --> T_JOBS & T_COMP
  I6 --> F_EMB
  I6 --> G_EMB
  Q_EMBED --> F_EMB
  Q_CLEANSE --> T_COMP
  Q_DISC --> DISC
  D1 --> D2 --> D3
  D1 --> CC
  D3 --> B_ALL
  D3 --> T_COMP
  Q_PARSE --> PARSE
  U1 --> U2 --> U3 --> U4
  U2 -- "download" --> STORAGE
  U3 --> G_GEN
  U4 --> T_RES
  Q_SCORE --> MATCH
  M1 --> M2 --> M3 --> M4 --> M5
  M1 --> F_CAND
  M3 --> G_GEN
  M5 --> T_MATCH
  G_GEN & G_EMB --- G_PACE

  API & WORKER -. "errors" .-> SENTRY
  FSENTRY -. "errors" .-> SENTRY
  ENV -. "configures" .-> API & WORKER & BROWSER & SUPA
  TOOLS -. "run" .-> ENV
  MIG --- K_DB
```
