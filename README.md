```mermaid
flowchart TB
  subgraph SIGNIN["Sign in"]
    direction LR
    A1["Open the app<br/>React 19 · Vite SPA"] --> A2["Sign in<br/>Google · Microsoft"] --> A3["Supabase Auth<br/>PKCE · linked by email"] --> A4["Session<br/>JWT · back where they were"] --> A5["Call the API<br/>Bearer token · /api/v1"] --> A6["Check the token<br/>600/min per IP · getUser"] --> A7["Mark active<br/>last_active_at · daily"]
  end

  subgraph RESUME["Resume"]
    direction LR
    R1["Upload resume<br/>PDF · DOCX · 10 MB"] --> R2["Check the file<br/>magic bytes · 10 an hour"] --> R3["Hash + store file<br/>SHA-256 · Storage"] --> R4["Queue parse<br/>parse-resume · priority"] --> R5["Extract text<br/>pdf-parse · mammoth<br/>8 warm threads · 256 MB · 30 s"] --> R6["Parse resume<br/>Gemini · Zod schema<br/>fair line · 429 fallback"] --> R7["Review details<br/>roles · level · history"]
  end

  subgraph PROFILE["Profile"]
    direction LR
    P1["Confirm details<br/>20 an hour · validated"] --> P2["Normalise roles<br/>trim · no blanks or repeats"] --> P3["Save profile<br/>profiles · user_role_summaries"] --> P4["Embed new only<br/>role summaries · profile"] --> P5["Check changes<br/>roles · details · failed run"] --> P6["Queue scoring<br/>on demand · right away"]
  end

  subgraph DISCOVERY["Weekly discovery · Saturday 10am"]
    direction LR
    D1["Common Crawl index<br/>board URLs"] --> D2["Read board ids<br/>skip the boards' own sites"] --> D3["Verify boards<br/>fetch jobs · AU only"] --> D4["Save companies<br/>companies table"]
  end

  subgraph SYNC["Nightly job sync · 3am Sydney"]
    direction LR
    S1["Nightly trigger<br/>pg-boss cron"] --> S2["Load companies<br/>dispatch-job-syncs"] --> S3["Board queues<br/>13 boards · per host"] --> S4["Fetch job boards<br/>public APIs · robots.txt · backoff"] --> S5["Filter jobs<br/>Australia · duplicates · Prosple's"] --> S6["Fetch and read ads<br/>type · mode · pay · drop closed"]
  end

  subgraph SAVE["Save and embed"]
    direction LR
    E1["Skip unchanged<br/>content_hash"] --> E2["Clean the ad<br/>facts · key · title signals"] --> E3["Save jobs<br/>upsert"] --> E4["Copy or embed<br/>ads · summaries"] --> E5["Close old jobs<br/>gone from the board"]
  end

  subgraph AFTER["After the syncs"]
    direction LR
    F1["Retry embeddings<br/>embed-jobs"] --> F2["Cleanse<br/>names · failing companies<br/>feedback over 90 days"] --> F3["Pick active users<br/>used in 14 days"] --> F4["Queue scoring<br/>dispatch-match-scoring"]
  end

  subgraph SCORING["Scoring · SQL, no AI"]
    direction LR
    M1["Read profile<br/>embedded at confirm"] --> M2["Role match<br/>summaries · title words"] --> M3["Ad fit<br/>z-score among their ads"] --> M4["Level<br/>below · fits · 1, 2 or 3+ up"] --> M5["Logistic model<br/>p · weights.ts · version 5"] --> M6["Score · caps<br/>100 × p · hard needs"] --> M7["Yours<br/>score ≥ 30 · up to 250"] --> M8["Save changes<br/>best 30 first · NOTIFY"]
  end

  subgraph SEE["What users see"]
    direction LR
    U1["Visitor feed<br/>newest first · ?q= keywords"]
    U2["Live matches<br/>stream · best 30 first"]
    U3["Yours · More roles · Applied<br/>Apply · Undo · Move back, instant"]
    U4["Edit profile<br/>all matches re-graded"]
  end

  subgraph FEEDBACK["Feedback · retraining"]
    direction LR
    B1["Seen<br/>top 20 of Yours · half on screen 800ms<br/>once a session · sent every 15 s"] --> B3["user_job_feedback<br/>one row per user and job<br/>best place · sessions seen · outcome"]
    B2["Apply 1 · Undo or Move back -1<br/>in the same request"] --> B3
    B3 --> B4["calibrate --with-feedback<br/>300 actions from 50 users<br/>within 20% of live · no worse on both holdouts"]
  end

  subgraph PLATFORM["Platform"]
    direction LR
    X1["Hono API<br/>Node 24 · :3001<br/>CSP · CORS · rate limits"]
    X2["pg-boss worker<br/>retries · LISTEN/NOTIFY"]
    X3["Postgres 17<br/>pgvector · RLS<br/>session pooler · 15 clients"]
    X4["Storage<br/>resumes private · logos public"]
    X5["Gemini<br/>parse · embeddings"]
  end

  subgraph REPO["Repository"]
    direction LR
    G1["project/<br/>package.json: npm ci installs all<br/>env/ · supabase/ · certs/<br/>docs/guide.md · prettier"]
    G2["database/<br/>migrations · queries"]
    G3["server/<br/>config/ · scripts/ · src/**/tests/"]
    G4["frontend/<br/>config/ · src/**/tests/<br/>tests/ e2e · perf · support"]
  end

  A7 --> U1
  A5 --> R1
  R7 --> P1
  P6 --> M1
  D4 -->|"new companies join the next sync"| S2
  S6 --> E1
  E5 -->|"once every sync is done"| F1
  F4 --> M1
  M8 --> U2
  U2 --> U3
  U3 --> B1
  U3 --> B2
  B4 -->|"weights.ts"| M5
  U4 --> P1
```
