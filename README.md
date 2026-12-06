```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 24, "rankSpacing": 34, "padding": 10}, "themeVariables": {"fontSize": "13px", "lineColor": "#5B5B5B", "edgeLabelBackground": "#FFFFFF"}}}%%
flowchart TB
  subgraph SIGNIN["SIGN IN"]
    direction LR
    A1("<b>Open the website</b><br/><small>anyone can browse jobs</small>"):::user
    A2("<b>Sign in</b><br/><small>Google or Microsoft</small>"):::user
    A3("<b>Check who they are</b><br/><small>Supabase sign-in</small>"):::step
    A4("<b>Every request checked</b><br/><small>signed in · not too many</small>"):::step
    A5("<b>Note the visit</b><br/><small>once a day</small>"):::step
    A6("<b>Their jobs page</b><br/><small>Yours · More roles · Applied</small>"):::see
    A1 --> A2
    A2 --> A3
    A3 --> A4
    A4 --> A5
    A5 --> A6
  end
  subgraph RESUME["RESUME"]
    direction LR
    R1("<b>Upload resume</b><br/><small>PDF or Word · up to 10 MB</small>"):::user
    R2("<b>Check the file</b><br/><small>really PDF or Word</small>"):::step
    R3("<b>Save the file</b><br/><small>5 uploads a day</small>"):::step
    R4("<b>Queue: read resume</b><br/><small>ahead of nightly work</small>"):::queue
    R5("<b>Pull out the text</b><br/><small>PDF or Word</small>"):::step
    R6("<b>Read it with AI</b><br/><small>Gemini</small>"):::step
    R7("<b>Show what we found</b><br/><small>roles · level · history</small>"):::see
    R1 --> R2
    R2 --> R3
    R3 --> R4
    R4 --> R5
    R5 --> R6
    R6 --> R7
  end
  subgraph PROFILE["PROFILE"]
    direction RL
    P1("<b>Confirm details</b><br/><small>user checks and edits</small>"):::user
    P2("<b>Tidy the roles</b><br/><small>no blanks or repeats</small>"):::step
    P3("<b>Save profile</b><br/><small>roles · level · history</small>"):::step
    P4("<b>Understand the roles</b><br/><small>AI · new ones only</small>"):::step
    P5("<b>Check what changed</b><br/><small>nothing changed: stop</small>"):::step
    P6("<b>Queue: score now</b><br/><small>right away</small>"):::queue
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P5 --> P6
  end
  subgraph DISCOVERY["WEEKLY: FIND COMPANIES"]
    direction LR
    D1("<b>Every Saturday</b><br/><small>10am</small>"):::queue
    D2("<b>Search the web</b><br/><small>for job board pages</small>"):::step
    D3("<b>Check each company</b><br/><small>has Australian jobs</small>"):::step
    D4("<b>Save companies</b><br/><small>synced from tonight</small>"):::step
    D1 --> D2
    D2 --> D3
    D3 --> D4
  end
  subgraph SYNC["NIGHTLY: FETCH JOBS"]
    direction LR
    S1("<b>Every night</b><br/><small>3am</small>"):::queue
    S2("<b>Queue each company</b><br/><small>a line per job board</small>"):::queue
    S3("<b>Fetch their jobs</b><br/><small>13 job boards</small>"):::step
    S4("<b>Keep Australian jobs</b><br/><small>drop the rest</small>"):::step
    S5("<b>Remove duplicates</b><br/><small>same job, two places</small>"):::step
    S6("<b>Read each ad</b><br/><small>type · place · closed?</small>"):::step
    S1 --> S2
    S2 --> S3
    S3 --> S4
    S4 --> S5
    S5 --> S6
  end
  subgraph SAVE["NIGHTLY: SAVE JOBS"]
    direction RL
    E1("<b>Skip unchanged ads</b><br/><small>nothing to redo</small>"):::step
    E2("<b>Pick out the facts</b><br/><small>level · pay · needs</small>"):::step
    E3("<b>Save jobs</b><br/><small>new and updated</small>"):::step
    E4("<b>Understand new ads</b><br/><small>AI</small>"):::step
    E5("<b>Close old jobs</b><br/><small>gone from the board</small>"):::step
    E1 --> E2
    E2 --> E3
    E3 --> E4
    E4 --> E5
  end
  subgraph AFTER["NIGHTLY: AFTER EVERY COMPANY"]
    direction LR
    F1("<b>Finish the AI work</b><br/><small>ads the night missed</small>"):::step
    F2("<b>Clean up</b><br/><small>old jobs · resume files</small>"):::step
    F3("<b>Pick active users</b><br/><small>here in the last 14 days</small>"):::step
    F4("<b>Queue: score everyone</b><br/><small>each active user</small>"):::queue
    F1 --> F2
    F2 --> F3
    F3 --> F4
  end
  subgraph SCORING["SCORING"]
    direction LR
    M1("<b>Read the profile</b><br/><small>roles · level · home</small>"):::step
    M2("<b>Compare every job</b><br/><small>role · resume · level · place</small>"):::step
    M3("<b>Score each job</b><br/><small>1 to 99 · no AI</small>"):::step
    M4("<b>Fill Yours</b><br/><small>30 and up · at least 250</small>"):::step
    M5("<b>Save changes</b><br/><small>best first</small>"):::step
    M6("<b>Matches appear</b><br/><small>live, best first</small>"):::see
    M1 --> M2
    M2 --> M3
    M3 --> M4
    M4 --> M5
    M5 --> M6
  end
  SIGNIN --> RESUME
  RESUME --> PROFILE
  PROFILE --> SCORING
  PROFILE ~~~ DISCOVERY
  DISCOVERY -->|"new companies, next night"| SYNC
  SYNC --> SAVE
  SAVE -->|"once every company is done"| AFTER
  AFTER -->|"every active user"| SCORING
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
```
