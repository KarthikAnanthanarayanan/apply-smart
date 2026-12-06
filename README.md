```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 24, "rankSpacing": 34, "padding": 10}, "themeVariables": {"fontSize": "13px", "lineColor": "#5B5B5B", "edgeLabelBackground": "#FFFFFF"}}}%%
flowchart TB
  subgraph SIGNIN["SIGN IN"]
    direction LR
    A1("<b>Open the website</b><br/><small>anyone can browse jobs</small>"):::user
    A2("<b>Sign in</b><br/><small>Google or Microsoft</small>"):::user
    A3("<b>Check who they are</b><br/><small>Supabase sign-in</small>"):::signin
    A4("<b>Every request checked</b><br/><small>signed in · not too many</small>"):::signin
    A5("<b>Note the visit</b><br/><small>once a day</small>"):::signin
    A6("<b>Their jobs page</b><br/><small>Yours · More roles · Applied</small>"):::user
    A1 --> A2
    A2 --> A3
    A3 --> A4
    A4 --> A5
    A5 --> A6
  end
  subgraph RESUME["RESUME"]
    direction LR
    R1("<b>Upload resume</b><br/><small>PDF or Word · up to 10 MB</small>"):::user
    R2("<b>Check the file</b><br/><small>really PDF or Word</small>"):::resume
    R3("<b>Save the file</b><br/><small>5 uploads a day</small>"):::resume
    R4("<b>Queue: read resume</b><br/><small>ahead of nightly work</small>"):::queue
    R5("<b>Pull out the text</b><br/><small>PDF or Word</small>"):::resume
    R6("<b>Read it with AI</b><br/><small>Gemini</small>"):::resume
    R7("<b>Show what we found</b><br/><small>roles · level · history</small>"):::user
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
    P2("<b>Tidy the roles</b><br/><small>no blanks or repeats</small>"):::profile
    P3("<b>Save profile</b><br/><small>roles · level · history</small>"):::profile
    P4("<b>Understand the roles</b><br/><small>AI · new ones only</small>"):::profile
    P5("<b>Check what changed</b><br/><small>nothing changed: stop</small>"):::profile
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
    D2("<b>Search the web</b><br/><small>for job board pages</small>"):::discover
    D3("<b>Check each company</b><br/><small>has Australian jobs</small>"):::discover
    D4("<b>Save companies</b><br/><small>synced from tonight</small>"):::discover
    D1 --> D2
    D2 --> D3
    D3 --> D4
  end
  subgraph SYNC["NIGHTLY: FETCH JOBS"]
    direction LR
    S1("<b>Every night</b><br/><small>3am</small>"):::queue
    S2("<b>Queue each company</b><br/><small>a line per job board</small>"):::queue
    S3("<b>Fetch their jobs</b><br/><small>13 job boards</small>"):::sync
    S4("<b>Keep Australian jobs</b><br/><small>drop the rest</small>"):::sync
    S5("<b>Remove duplicates</b><br/><small>same job, two places</small>"):::sync
    S6("<b>Read each ad</b><br/><small>type · place · closed?</small>"):::sync
    S1 --> S2
    S2 --> S3
    S3 --> S4
    S4 --> S5
    S5 --> S6
  end
  subgraph SAVE["NIGHTLY: SAVE JOBS"]
    direction RL
    E1("<b>Skip unchanged ads</b><br/><small>nothing to redo</small>"):::sync
    E2("<b>Pick out the facts</b><br/><small>level · pay · needs</small>"):::sync
    E3("<b>Save jobs</b><br/><small>new and updated</small>"):::sync
    E4("<b>Understand new ads</b><br/><small>AI</small>"):::sync
    E5("<b>Close old jobs</b><br/><small>gone from the board</small>"):::sync
    E1 --> E2
    E2 --> E3
    E3 --> E4
    E4 --> E5
  end
  subgraph AFTER["NIGHTLY: AFTER EVERY COMPANY"]
    direction LR
    F1("<b>Finish the AI work</b><br/><small>ads the night missed</small>"):::sync
    F2("<b>Clean up</b><br/><small>old jobs · resume files</small>"):::sync
    F3("<b>Pick active users</b><br/><small>here in the last 14 days</small>"):::sync
    F4("<b>Queue: score everyone</b><br/><small>each active user</small>"):::queue
    F1 --> F2
    F2 --> F3
    F3 --> F4
  end
  subgraph SCORING["SCORING"]
    direction LR
    M1("<b>Read the profile</b><br/><small>roles · level · home</small>"):::score
    M2("<b>Compare every job</b><br/><small>role · resume · level · place</small>"):::score
    M3("<b>Score each job</b><br/><small>1 to 99 · no AI</small>"):::score
    M4("<b>Fill Yours</b><br/><small>30 and up · at least 250</small>"):::score
    M5("<b>Save changes</b><br/><small>best first</small>"):::score
    M6("<b>Matches appear</b><br/><small>live, best first</small>"):::user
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
  classDef user fill:#2F6FED,stroke:#1D4FB8,stroke-width:1.5px,color:#FFFFFF
  classDef queue fill:#7B5BD6,stroke:#5A3DB0,stroke-width:1.5px,color:#FFFFFF
  classDef signin fill:#EEF1F4,stroke:#AEB7C2,stroke-width:1.5px,color:#1F1F1F
  classDef resume fill:#E5F4EA,stroke:#7CC49A,stroke-width:1.5px,color:#1F1F1F
  classDef profile fill:#E2F5F4,stroke:#6CC5BE,stroke-width:1.5px,color:#1F1F1F
  classDef discover fill:#FDEBDD,stroke:#EFA56B,stroke-width:1.5px,color:#1F1F1F
  classDef sync fill:#FBF3D9,stroke:#DDB84E,stroke-width:1.5px,color:#1F1F1F
  classDef score fill:#FBE6EF,stroke:#E38DB1,stroke-width:1.5px,color:#1F1F1F
  style SIGNIN fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style RESUME fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style PROFILE fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style DISCOVERY fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SYNC fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SAVE fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style AFTER fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style SCORING fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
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
