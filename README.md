### Adhoc

```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 28, "rankSpacing": 40, "padding": 14}, "themeVariables": {"fontSize": "13px", "lineColor": "#2B2B2B"}}}%%
flowchart TB
  subgraph SIGNIN["SIGN IN"]
    direction LR
    A1("<b>Open the app</b><br/><small>React 19 · Vite SPA</small>"):::user
    A2("<b>Sign in</b><br/><small>Google · Microsoft</small>"):::user
    A3("<b>Supabase Auth</b><br/><small>PKCE<br/>linked by email</small>"):::step
    A4("<b>Session</b><br/><small>JWT · back where<br/>they were</small>"):::step
    A5("<b>Call the API</b><br/><small>Bearer token<br/>/api/v1</small>"):::step
    A6("<b>Check the token</b><br/><small>600/min per IP<br/>verified locally<br/>with JWKS</small>"):::step
    A7("<b>Stale matches?</b><br/><small>never scored ·<br/>last run failed ·<br/>jobs or model newer</small>"):::step
    A8("<b>Signed-in app</b><br/><small>shows saved matches<br/>live while rescoring</small>"):::see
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
    R2("<b>Check the file</b><br/><small>magic bytes<br/>10 an hour</small>"):::step
    R3("<b>Hash + store file</b><br/><small>SHA-256 · 5 in 24 h<br/>by its name</small>"):::step
    R4("<b>Queue parse</b><br/><small>parse-resume<br/>priority</small>"):::queue
    R5("<b>Extract text</b><br/><small>pdf-parse · mammoth</small>"):::step
    R6("<b>Separate reader</b><br/><small>8 warm threads<br/>256 MB · 30 s</small>"):::step
    R7("<b>Parse resume</b><br/><small>Gemini · Zod schema</small>"):::step
    R8("<b>Review details</b><br/><small>roles · level<br/>history</small>"):::see
    R1 --> R2
    R2 --> R3
    R3 --> R4
    R4 --> R5
    R5 --> R6
    R6 --> R7
    R7 --> R8
  end
  subgraph PROFILE["PROFILE"]
    direction LR
    P1("<b>Confirm details</b><br/><small>20 an hour<br/>validated</small>"):::user
    P2("<b>Normalise roles</b><br/><small>trim · no blanks<br/>or repeats</small>"):::step
    P3("<b>Save profile</b><br/><small>profiles · level<br/>details</small>"):::step
    P4("<b>Embed new only</b><br/><small>role summaries<br/>titles · profile</small>"):::step
    P5("<b>Save roles</b><br/><small>on the profile<br/>with summaries</small>"):::step
    P6("<b>Check changes</b><br/><small>roles · details<br/>failed run</small>"):::step
    P7("<b>Queue scoring</b><br/><small>full run<br/>right away</small>"):::queue
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
  end
  subgraph SCORING["SCORING"]
    direction LR
    M1("<b>Read profile</b><br/><small>stale open with<br/>same inputs:<br/>changed jobs only</small>"):::step
    M2("<b>Role match</b><br/><small>titles · summaries</small>"):::step
    M3("<b>Ad fit</b><br/><small>vs their<br/>average fit</small>"):::step
    M4("<b>Level · stage</b><br/><small>2+ up · student<br/>intern before grad<br/>never place or pay</small>"):::step
    M5("<b>Logistic model</b><br/><small>chance · newest<br/>saved weights</small>"):::step
    M6("<b>Yours</b><br/><small>score ≥ 30<br/>at least 250</small>"):::step
    M7("<b>Score</b><br/><small>0-100 curve</small>"):::step
    M8("<b>Save changes</b><br/><small>best 30 first<br/>no AI</small>"):::step
    M1 --> M2
    M2 --> M3
    M3 --> M4
    M4 --> M5
    M5 --> M6
    M6 --> M7
    M7 --> M8
  end
  SIGNIN ==>|"new user: Signed-in app<br/>→ Upload resume"| RESUME
  RESUME ==>|"Review details<br/>→ Confirm details"| PROFILE
  PROFILE ==>|"Queue scoring<br/>→ Read profile"| SCORING
  SIGNIN ==>|"if stale: Stale matches?<br/>→ Read profile"| SCORING
  classDef user fill:#EAF1FD,stroke:#8AB0EC,stroke-width:1.5px,color:#1F1F1F
  classDef queue fill:#EFECFC,stroke:#ABA0E6,stroke-width:1.5px,color:#1F1F1F
  classDef step fill:#F4F4F2,stroke:#C8C8C3,stroke-width:1.5px,color:#1F1F1F
  classDef see fill:#FDF4D3,stroke:#E7BE45,stroke-width:1.5px,color:#1F1F1F
  style SIGNIN fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style RESUME fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style PROFILE fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style SCORING fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
```

### CRON

```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 28, "rankSpacing": 40, "padding": 14}, "themeVariables": {"fontSize": "13px", "lineColor": "#2B2B2B"}}}%%
flowchart TB
  subgraph DISCOVERY["WEEKLY DISCOVERY"]
    direction LR
    D1("<b>Weekly discovery</b><br/><small>Common Crawl<br/>Sat 10am · skip if<br/>snapshot searched</small>"):::queue
    D2("<b>Search snapshot</b><br/><small>CC index<br/>board URLs</small>"):::step
    D3("<b>Read board ids</b><br/><small>skip the boards'<br/>own sites</small>"):::step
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
    S4("<b>Fetch job boards</b><br/><small>public APIs<br/>backoff</small>"):::step
    S5("<b>Filter jobs</b><br/><small>Australia<br/>duplicate_key</small>"):::step
    S6("<b>Remove duplicates</b><br/><small>own posts<br/>Prosple's</small>"):::step
    S7("<b>Fetch ads</b><br/><small>Workday · PageUp<br/>5 more</small>"):::step
    S8("<b>Read the ads</b><br/><small>type · mode<br/>drop closed</small>"):::step
    S1 --> S2
    S2 --> S3
    S3 --> S4
    S4 --> S5
    S5 --> S6
    S6 --> S7
    S7 --> S8
  end
  subgraph SAVE["SAVE AND EMBED"]
    direction LR
    E1("<b>Skip unchanged</b><br/><small>content_hash</small>"):::step
    E2("<b>Clean the ad</b><br/><small>facts · key<br/>summary</small>"):::step
    E3("<b>Save jobs</b><br/><small>upsert · storedRaw</small>"):::step
    E4("<b>Copy embeddings</b><br/><small>same ad or summary</small>"):::step
    E5("<b>Close old jobs</b><br/><small>gone from the board</small>"):::step
    E1 --> E2
    E2 --> E3
    E3 --> E4
    E4 --> E5
  end
  subgraph AFTER["AFTER THE SYNCS"]
    direction LR
    F1("<b>Embed new</b><br/><small>ads · summaries<br/>titles · Batch API</small>"):::step
    F2("<b>Cleanse</b><br/><small>prune<br/>resume files</small>"):::step
    F1 --> F2
  end
  subgraph RECAL["NIGHTLY RECALIBRATION"]
    direction LR
    C1("<b>Nightly<br/>recalibration</b><br/><small>pg-boss cron · 1am</small>"):::queue
    C2("<b>Load feedback</b><br/><small>applies · sightings</small>"):::step
    C3("<b>Enough new?</b><br/><small>300 actions<br/>50 users</small>"):::step
    C4("<b>Learn weights</b><br/><small>oldest 80%<br/>each within 20%</small>"):::step
    C5("<b>Keep if better</b><br/><small>newest 20%<br/>no more mistakes</small>"):::step
    C6("<b>Save version</b><br/><small>match_models<br/>read by scoring</small>"):::step
    C1 --> C2
    C2 --> C3
    C3 --> C4
    C4 --> C5
    C5 --> C6
  end
  DISCOVERY ==>|"Save companies<br/>→ Load companies"| SYNC
  SYNC ==>|"Read the ads<br/>→ Skip unchanged"| SAVE
  SAVE ==>|"once every sync is done:<br/>Close old jobs → Embed new"| AFTER
  AFTER ~~~ RECAL
  classDef user fill:#EAF1FD,stroke:#8AB0EC,stroke-width:1.5px,color:#1F1F1F
  classDef queue fill:#EFECFC,stroke:#ABA0E6,stroke-width:1.5px,color:#1F1F1F
  classDef step fill:#F4F4F2,stroke:#C8C8C3,stroke-width:1.5px,color:#1F1F1F
  classDef see fill:#FDF4D3,stroke:#E7BE45,stroke-width:1.5px,color:#1F1F1F
  style DISCOVERY fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style SYNC fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style SAVE fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style AFTER fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
  style RECAL fill:#FAFAF8,stroke:#9A9A95,stroke-width:1.5px,color:#3A3A3A
```
