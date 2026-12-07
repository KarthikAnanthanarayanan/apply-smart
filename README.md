```mermaid
%%{init: {"theme": "base", "flowchart": {"curve": "step", "nodeSpacing": 36, "rankSpacing": 64, "padding": 16, "htmlLabels": true}, "themeVariables": {"fontFamily": "Inter, -apple-system, BlinkMacSystemFont, Segoe UI, Helvetica, Arial, sans-serif", "fontSize": "14px", "lineColor": "#5B5B5B", "primaryTextColor": "#1F1F1F", "clusterBkg": "transparent", "clusterBorder": "transparent", "titleColor": "#8A8A8A", "edgeLabelBackground": "#FFFFFF"}}}%%
flowchart TB
  subgraph DISCOVERY["WEEKLY DISCOVERY"]
    direction LR
    D1("<b>Weekly discovery</b><br/><small>pg-boss cron · Sat 10am</small>"):::queue
    D2("<b>Already searched?</b><br/><small>crawl_runs · newest snapshot</small>"):::step
    D3("<b>Search snapshot</b><br/><small>Common Crawl · board URLs</small>"):::step
    D4("<b>Read board ids</b><br/><small>new only · not boards' own sites</small>"):::step
    D5("<b>Verify boards</b><br/><small>fetch jobs · AU only</small>"):::step
    D6("<b>Save companies</b><br/><small>companies table</small>"):::step
    D7("<b>Record snapshot</b><br/><small>crawl_runs · counts</small>"):::step
    D1 --> D2 --> D3 --> D4 --> D5 --> D6 --> D7
  end
  subgraph SYNC["NIGHTLY JOB SYNC"]
    direction LR
    S1("<b>Nightly trigger</b><br/><small>pg-boss cron · 3am</small>"):::queue
    S2("<b>Load companies</b><br/><small>dispatch-job-syncs</small>"):::step
    S3("<b>Board queues</b><br/><small>13 boards · per host</small>"):::step
    S4("<b>Fetch job boards</b><br/><small>public APIs · backoff<br/>failed night counted</small>"):::step
    S5("<b>Filter jobs</b><br/><small>Australia · duplicate_key</small>"):::step
    S6("<b>Fetch ads</b><br/><small>Workday · PageUp · 5 more</small>"):::step
    S7("<b>Read the ads</b><br/><small>type · mode · drop closed</small>"):::step
    S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7
  end
  subgraph SAVE["SAVE AND EMBED"]
    direction LR
    E1("<b>Skip unchanged</b><br/><small>content_hash</small>"):::step
    E2("<b>Clean the ad</b><br/><small>facts · key · summary</small>"):::step
    E3("<b>Save jobs</b><br/><small>upsert · storedRaw</small>"):::step
    E4("<b>Copy embeddings</b><br/><small>same ad or summary</small>"):::step
    E5("<b>Close old jobs</b><br/><small>gone from the board<br/>empty: 2nd night</small>"):::step
    E1 --> E2 --> E3 --> E4 --> E5
  end
  subgraph AFTER["AFTER THE SYNCS"]
    direction LR
    F1("<b>Embed new</b><br/><small>ads · summaries · titles<br/>Batch API</small>"):::step
    F2("<b>Cleanse</b><br/><small>3 failed nights in a row<br/>deletes the company</small>"):::step
    F3("<b>Tidy up</b><br/><small>names · 90-day feedback</small>"):::step
    F4("<b>Resume files</b><br/><small>none a parse waits for</small>"):::step
    F1 --> F2 --> F3 --> F4
  end
  subgraph RECAL["NIGHTLY RECALIBRATION"]
    direction LR
    C1("<b>Nightly recalibration</b><br/><small>pg-boss cron · 1am</small>"):::queue
    C2("<b>Load feedback</b><br/><small>applies · sightings</small>"):::step
    C3("<b>Enough new?</b><br/><small>300 actions · 50 users</small>"):::step
    C4("<b>Learn weights</b><br/><small>oldest 80% · each within 20%</small>"):::step
    C5("<b>Keep if better</b><br/><small>newest 20% · no more mistakes</small>"):::step
    C6("<b>Save version</b><br/><small>match_models · read by scoring</small>"):::step
    C1 --> C2 --> C3 --> C4 --> C5 --> C6
  end
  subgraph SIGNIN["SIGN IN"]
    direction LR
    A1("<b>Open the app</b><br/><small>React 19 · Vite SPA</small>"):::user
    A2("<b>Sign in</b><br/><small>Google · Microsoft</small>"):::user
    A3("<b>Supabase Auth</b><br/><small>PKCE · linked by email</small>"):::step
    A4("<b>Session</b><br/><small>JWT · back where they were</small>"):::step
    A5("<b>Call the API</b><br/><small>Bearer token · /api/v1</small>"):::step
    A6("<b>Check the token</b><br/><small>600/min per IP · JWKS</small>"):::step
    A7("<b>Stale matches?</b><br/><small>never scored · run failed<br/>jobs or model newer</small>"):::step
    A8("<b>Signed-in app</b><br/><small>saved matches · live rescoring</small>"):::see
    A1 --> A2 --> A3 --> A4 --> A5 --> A6 --> A7 --> A8
  end
  subgraph RESUME["RESUME"]
    direction LR
    R1("<b>Upload resume</b><br/><small>PDF · DOCX · 10 MB</small>"):::user
    R2("<b>Check the file</b><br/><small>magic bytes · 10 an hour</small>"):::step
    R3("<b>Hash + store file</b><br/><small>SHA-256 · 5 in 24 h</small>"):::step
    R4("<b>Queue parse</b><br/><small>parse-resume · priority</small>"):::queue
    R5("<b>Extract text</b><br/><small>pdf-parse · mammoth</small>"):::step
    R6("<b>Separate reader</b><br/><small>8 warm threads · 256 MB · 30 s</small>"):::step
    R7("<b>Parse resume</b><br/><small>Gemini · Zod schema</small>"):::step
    R8("<b>Review details</b><br/><small>roles · level · history</small>"):::see
    R1 --> R2 --> R3 --> R4 --> R5 --> R6 --> R7 --> R8
  end
  subgraph PROFILE["PROFILE"]
    direction LR
    P1("<b>Confirm details</b><br/><small>20 an hour · validated</small>"):::user
    P2("<b>Normalise roles</b><br/><small>trim · no blanks or repeats</small>"):::step
    P3("<b>Save profile</b><br/><small>profiles · level · details</small>"):::step
    P4("<b>Embed new only</b><br/><small>summaries · titles · profile</small>"):::step
    P5("<b>Save roles</b><br/><small>on the profile · summaries</small>"):::step
    P6("<b>Check changes</b><br/><small>roles · details · failed run</small>"):::step
    P7("<b>Queue scoring</b><br/><small>score-matches · full run</small>"):::queue
    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
  end
  subgraph SCORING["SCORING"]
    direction LR
    M1("<b>Read profile</b><br/><small>stale open, same inputs:<br/>changed jobs only</small>"):::step
    M2("<b>Role match</b><br/><small>titles · summaries</small>"):::step
    M3("<b>Ad fit</b><br/><small>vs their average fit</small>"):::step
    M4("<b>Level · stage</b><br/><small>2+ up · intern before grad<br/>never place or pay</small>"):::step
    M5("<b>Logistic model</b><br/><small>chance · newest saved weights</small>"):::step
    M6("<b>Yours</b><br/><small>score ≥ 30 · at least 250</small>"):::step
    M7("<b>Score</b><br/><small>0-100 curve</small>"):::step
    M8("<b>Save changes</b><br/><small>best 30 first · no AI</small>"):::step
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> M8
  end
  subgraph KEY[" "]
    direction LR
    K1("<b>What a user does</b>"):::user
    K2("<b>Schedules and queues</b>"):::queue
    K3("<b>Server steps</b>"):::step
    K4("<b>What users see</b>"):::see
    K1 ~~~ K2 ~~~ K3 ~~~ K4
  end
  DISCOVERY -->|"Save companies → Load companies"| SYNC
  SYNC -->|"Read the ads → Skip unchanged"| SAVE
  SAVE -->|"once every sync is done: Close old jobs → Embed new"| AFTER
  AFTER ~~~ RECAL
  SAVE -->|"a job changed: Save jobs → Stale matches?"| SIGNIN
  RECAL -->|"a newer model: Save version → Stale matches?"| SIGNIN
  SIGNIN -->|"new user: Signed-in app → Upload resume"| RESUME
  RESUME -->|"Review details → Confirm details"| PROFILE
  PROFILE -->|"Queue scoring → Read profile"| SCORING
  SIGNIN -->|"if stale: Stale matches? → Read profile"| SCORING
  SCORING ~~~ KEY
  linkStyle default stroke:#5B5B5B,stroke-width:1.6px
  classDef user fill:#EAF1FD,stroke:#8AB0EC,stroke-width:1.5px,color:#1F1F1F,rx:9,ry:9
  classDef queue fill:#EFECFC,stroke:#ABA0E6,stroke-width:1.5px,color:#1F1F1F,rx:9,ry:9
  classDef step fill:#F4F4F2,stroke:#C8C8C3,stroke-width:1.5px,color:#1F1F1F,rx:9,ry:9
  classDef see fill:#FDF4D3,stroke:#E7BE45,stroke-width:1.5px,color:#1F1F1F,rx:9,ry:9
  style DISCOVERY fill:transparent,stroke:transparent,color:#8A8A8A
  style SYNC fill:transparent,stroke:transparent,color:#8A8A8A
  style SAVE fill:transparent,stroke:transparent,color:#8A8A8A
  style AFTER fill:transparent,stroke:transparent,color:#8A8A8A
  style RECAL fill:transparent,stroke:transparent,color:#8A8A8A
  style SIGNIN fill:transparent,stroke:transparent,color:#8A8A8A
  style RESUME fill:transparent,stroke:transparent,color:#8A8A8A
  style PROFILE fill:transparent,stroke:transparent,color:#8A8A8A
  style SCORING fill:transparent,stroke:transparent,color:#8A8A8A
  style KEY fill:transparent,stroke:transparent
```
