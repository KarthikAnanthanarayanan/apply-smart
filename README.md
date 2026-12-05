```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 24, "rankSpacing": 34, "padding": 10}, "themeVariables": {"fontSize": "13px", "lineColor": "#5B5B5B"}}}%%
flowchart TB
  subgraph SIGNIN["SIGN IN"]
    direction LR
    A1("<b>Open the app</b><br/><small>React 19 · Vite SPA</small>"):::user
    A2("<b>Sign in</b><br/><small>Google · Microsoft</small>"):::user
    A3("<b>Supabase Auth</b><br/><small>PKCE · linked by email</small>"):::step
    A4("<b>Session</b><br/><small>JWT · back where they were</small>"):::step
    A5("<b>Call the API</b><br/><small>Bearer token · /api/v1</small>"):::step
    A6("<b>Check the token</b><br/><small>600/min per IP · getUser</small>"):::step
    A7("<b>Mark active</b><br/><small>last_active_at · daily</small>"):::step
    A8("<b>Signed-in app</b><br/><small>Yours · More · Applied</small>"):::see
    A1 --> A2
    A2 --> A3
    A3 --> A4
    A4 --> A5
    A5 --> A6
    A6 --> A7
    A7 --> A8
  end
  subgraph RESUME["RESUME"]
    direction LR
    R1("<b>Upload resume</b><br/><small>PDF · DOCX · 10 MB</small>"):::user
    R2("<b>Check the file</b><br/><small>magic bytes · 10 an hour</small>"):::step
    R3("<b>Hash + store file</b><br/><small>SHA-256 · 5 in 24 h · by its name</small>"):::step
    R4("<b>Queue parse</b><br/><small>parse-resume · priority</small>"):::queue
    R5("<b>Extract text</b><br/><small>pdf-parse · mammoth</small>"):::step
    R6("<b>Sandboxed</b><br/><small>8 warm threads · 256 MB · 30 s</small>"):::step
    R7("<b>Parse resume</b><br/><small>Gemini · Zod schema</small>"):::step
    R8("<b>Review details</b><br/><small>roles · level · history</small>"):::see
    R1 --> R2
    R2 --> R3
    R3 --> R4
    R4 --> R5
    R5 --> R6
    R6 --> R7
    R7 --> R8
  end
  subgraph PROFILE["PROFILE"]
    direction RL
    P1("<b>Confirm details</b><br/><small>20 an hour · validated</small>"):::user
    P2("<b>Normalise roles</b><br/><small>trim · no blanks or repeats</small>"):::step
    P3("<b>Save profile</b><br/><small>profiles · level · details</small>"):::step
    P4("<b>Embed new only</b><br/><small>role summaries · profile</small>"):::step
    P5("<b>Save roles</b><br/><small>user_role_summaries</small>"):::step
    P6("<b>Check changes</b><br/><small>roles · details · failed run</small>"):::step
    P7("<b>Queue scoring</b><br/><small>on demand · right away</small>"):::queue
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
  end
  subgraph DISCOVERY["WEEKLY DISCOVERY"]
    direction LR
    D1("<b>Weekly discovery</b><br/><small>Common Crawl · Sat 10am</small>"):::queue
    D2("<b>Search snapshot</b><br/><small>CC index · board URLs</small>"):::step
    D3("<b>Read board ids</b><br/><small>skip the boards' own sites</small>"):::step
    D4("<b>Verify boards</b><br/><small>fetch jobs · AU only</small>"):::step
    D5("<b>Save companies</b><br/><small>companies table</small>"):::step
    D1 --> D2
    D2 --> D3
    D3 --> D4
    D4 --> D5
  end
  subgraph SYNC["NIGHTLY JOB SYNC"]
    direction LR
    S1("<b>Nightly trigger</b><br/><small>pg-boss cron · 3am</small>"):::queue
    S2("<b>Load companies</b><br/><small>dispatch-job-syncs</small>"):::step
    S3("<b>Board queues</b><br/><small>13 boards · per host</small>"):::step
    S4("<b>Fetch job boards</b><br/><small>public APIs · backoff</small>"):::step
    S5("<b>Filter jobs</b><br/><small>Australia · duplicate_key</small>"):::step
    S6("<b>Remove duplicates</b><br/><small>own posts · Prosple's</small>"):::step
    S7("<b>Fetch ads</b><br/><small>Workday · PageUp · 5 more</small>"):::step
    S8("<b>Read the ads</b><br/><small>type · mode · drop closed</small>"):::step
    S1 --> S2
    S2 --> S3
    S3 --> S4
    S4 --> S5
    S5 --> S6
    S6 --> S7
    S7 --> S8
  end
  subgraph SAVE["SAVE AND EMBED"]
    direction RL
    E1("<b>Skip unchanged</b><br/><small>content_hash</small>"):::step
    E2("<b>Clean the ad</b><br/><small>facts · key · title signals</small>"):::step
    E3("<b>Save jobs</b><br/><small>upsert · storedRaw</small>"):::step
    E4("<b>Copy embeddings</b><br/><small>same ad or summary</small>"):::step
    E5("<b>Embed new</b><br/><small>ads · summaries</small>"):::step
    E6("<b>Close old jobs</b><br/><small>gone from the board</small>"):::step
    E1 --> E2
    E2 --> E3
    E3 --> E4
    E4 --> E5
    E5 --> E6
  end
  subgraph AFTER["AFTER THE SYNCS"]
    direction LR
    F1("<b>Retry embeddings</b><br/><small>what the syncs missed</small>"):::step
    F2("<b>Cleanse</b><br/><small>flag agencies · prune</small>"):::step
    F3("<b>Pick active users</b><br/><small>used in 14 days</small>"):::step
    F4("<b>Queue scoring</b><br/><small>score-matches · nightly</small>"):::queue
    F1 --> F2
    F2 --> F3
    F3 --> F4
  end
  subgraph SCORING["SCORING"]
    direction LR
    M1("<b>Read profile</b><br/><small>embedded at confirm</small>"):::step
    M2("<b>Role match</b><br/><small>summaries · title words</small>"):::step
    M3("<b>Ad fit</b><br/><small>z-score among their ads</small>"):::step
    M4("<b>Level</b><br/><small>below · fits · 1, 2 or 3+ up</small>"):::step
    M5("<b>Logistic model</b><br/><small>p · weights.ts · version 5</small>"):::step
    M6("<b>Yours</b><br/><small>score ≥ 30 · up to 250</small>"):::step
    M7("<b>Score · caps</b><br/><small>100 × p · hard needs</small>"):::step
    M8("<b>Save changes</b><br/><small>best 30 first · no AI</small>"):::step
    M1 --> M2
    M2 --> M3
    M3 --> M4
    M4 --> M5
    M5 --> M6
    M6 --> M7
    M7 --> M8
  end
  subgraph SEE["WHAT USERS SEE"]
    direction RL
    U1("<b>Live matches</b><br/><small>stream · best 30 first</small>"):::see
    U2("<b>Your matches</b><br/><small>Yours · by score</small>"):::see
    U3("<b>Applied</b><br/><small>Applied tab · undo · recorded</small>"):::see
    U4("<b>Edit profile</b><br/><small>all matches re-graded</small>"):::user
    U5("<b>More roles</b><br/><small>every other open job</small>"):::see
    U6("<b>Search</b><br/><small>?q= keywords</small>"):::see
    U7("<b>Visitor feed</b><br/><small>no agencies · newest first</small>"):::see
    U1 --> U2
    U2 --> U3
    U6 --> U7
    U3 ~~~ U4 ~~~ U5 ~~~ U6
  end
  subgraph PLATFORM["PLATFORM"]
    direction LR
    X1("<b>Hono API</b><br/><small>Node 24 · :3001</small>"):::step
    X2("<b>Hardened</b><br/><small>CSP · CORS · rate limits</small>"):::step
    X3("<b>pg-boss worker</b><br/><small>retries · LISTEN/NOTIFY</small>"):::step
    X4("<b>Postgres 17</b><br/><small>pgvector · RLS</small>"):::step
    X5("<b>Storage</b><br/><small>resumes bucket · private</small>"):::step
    X6("<b>Scoring stream</b><br/><small>NOTIFY → SSE</small>"):::step
    X7("<b>Gemini</b><br/><small>fair line · 429 fallback</small>"):::step
    X8("<b>Logos</b><br/><small>public · 96 px WebP</small>"):::step
    X1 ~~~ X2
    X2 ~~~ X3
    X3 ~~~ X4
    X4 ~~~ X5
    X5 ~~~ X6
    X6 ~~~ X7
    X7 ~~~ X8
  end
  subgraph ENV["ENVIRONMENTS"]
    direction LR
    N1("<b>Local Supabase</b><br/><small>Colima VM · applysmart</small>"):::queue
    N2("<b>Studio + sign-in</b><br/><small>:54323 · OAuth keys</small>"):::step
    N3("<b>.env.local</b><br/><small>default · APP_ENV=local</small>"):::step
    N4("<b>.env.production</b><br/><small>deploys · real use</small>"):::step
    N5("<b>Production DB</b><br/><small>pooler · verify-full</small>"):::step
    N6("<b>Migrations</b><br/><small>npm run migrate</small>"):::step
    N7("<b>Tests</b><br/><small>node:test · Vitest · e2e</small>"):::step
    N8("<b>Format</b><br/><small>Prettier · project/</small>"):::step
    N1 --> N2
    N3 --> N4
    N4 --> N5
    N2 ~~~ N3
    N5 ~~~ N6 ~~~ N7 ~~~ N8
  end
  subgraph LEGEND[" "]
    direction LR
    L1("What a user does"):::user ~~~ L2("Schedules and queues"):::queue ~~~ L3("Server steps and platform"):::step ~~~ L4("What users see"):::see
  end
  SIGNIN --> RESUME
  RESUME --> PROFILE
  PROFILE --> SCORING
  PROFILE ~~~ DISCOVERY
  DISCOVERY -->|"new companies join the next sync"| SYNC
  SYNC --> SAVE
  SAVE -->|"once every sync is done"| AFTER
  AFTER -->|"every active user"| SCORING
  SCORING --> SEE
  SEE ~~~ PLATFORM ~~~ ENV ~~~ LEGEND
  classDef user fill:#EAF1FD,stroke:#8AB0EC,stroke-width:1.5px,color:#1F1F1F
  classDef queue fill:#EFECFC,stroke:#ABA0E6,stroke-width:1.5px,color:#1F1F1F
  classDef step fill:#F4F4F2,stroke:#C8C8C3,stroke-width:1.5px,color:#1F1F1F
  classDef see fill:#FDF4D3,stroke:#E7BE45,stroke-width:1.5px,color:#1F1F1F
  style SIGNIN fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style RESUME fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style PROFILE fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style DISCOVERY fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SYNC fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SAVE fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style AFTER fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SCORING fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SEE fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style PLATFORM fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style ENV fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style LEGEND fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
```

## How matching works

Every open job gets a score from 1 to 99 for each user, worked out in one SQL query (server/src/matching/shortlist.ts) with no AI call. The same weights apply to everyone; only the user's own signals differ.

```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 24, "rankSpacing": 34, "padding": 10}, "themeVariables": {"fontSize": "13px", "lineColor": "#5B5B5B"}}}%%
flowchart LR
  M1("<b>Profile</b><br/><small>wanted roles · level · study · where they live</small>"):::user
  M2("<b>Signals</b><br/><small>21 per job · shortlist.ts</small>"):::step
  M3("<b>Evidence total</b><br/><small>starting point + signal × weight</small>"):::step
  M4("<b>Chance of a good match</b><br/><small>0 to 1</small>"):::step
  M5("<b>Score</b><br/><small>1–99 · capped by unmet requirements</small>"):::step
  M6("<b>Yours</b><br/><small>30+ · at least 250 jobs</small>"):::see
  M7("<b>What users do</b><br/><small>apply · undo · move back</small>"):::user
  M8("<b>Weekly retraining</b><br/><small>kept only if no more mistakes</small>"):::queue
  M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> M8
  M8 -. new weights .-> M3
  classDef user fill:#EAF1FD,stroke:#8AB0EC,color:#1F1F1F
  classDef queue fill:#EFECFC,stroke:#ABA0E6,color:#1F1F1F
  classDef step fill:#F4F4F2,stroke:#C8C8C3,color:#1F1F1F
  classDef see fill:#FDF4D3,stroke:#E7BE45,color:#1F1F1F
```

1. **Signals.** For each job, the query works out 21 signals for the user: how close the job is to their wanted roles, whether its level fits theirs, whether it's an internship or graduate program in their field, and whether it's near where they live. matchFormula.ts lists every signal and says what it means.
2. **Evidence total.** Each signal is multiplied by its weight, and the results are added to a fixed starting point. A positive weight means the signal counts for a job; a negative weight means it counts against one.
3. **Chance of a good match.** The evidence total is squeezed into a chance between 0 and 1. The score is 100 times that chance, kept between 1 and 99. A requirement the user doesn't meet, such as a licence or a graduation window, caps the score.
4. **Yours.** Yours holds every job scoring 30 or more. If that's fewer than 250, it's topped up with the next best jobs, so it always holds at least 250.
5. **Learning.** The weights were learned from 4,252 jobs labelled GOOD, OKAY or BAD for 40 test people, from school leavers to executives across 27 occupations, and checked on 33 people they never saw. Each week they're retrained from what real users apply to and take back (learnWeights.ts, retrainFromUsers.ts). The new weights replace the old only if they make no more mistakes on behaviour they never learned from, and no weight can move more than a set amount at once.

**Glossary**

| Word | Meaning |
| --- | --- |
| signal | One fact about a job for this user, as a number (usually 0 or 1) |
| weight | How much a signal counts, and in which direction |
| starting point | What every job's evidence total starts from |
| evidence total | Starting point plus each signal times its weight |
| chance of a good match | The evidence total turned into a number between 0 and 1 |
| GOOD / OKAY / BAD | A job's label: worth applying to, a stretch, or not for them |
| mistake score | Of the GOOD jobs, the share ranked below a job that isn't GOOD (lower is better) |
| weight restraint | How strongly learning keeps weights near where they started, so a few examples can't swing them |
| sharpness | How close two jobs' evidence must be before their order counts as only half a mistake |
| practice rounds | Splitting the people into groups and learning from all but one, to check the weights on people they never saw |
| sign limit | A weight that common sense says must stay positive or negative, such as "near you" never counting against a job |
