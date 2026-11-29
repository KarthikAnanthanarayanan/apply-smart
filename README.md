```mermaid
flowchart LR
  subgraph USER["👤 Onboarding"]
    direction TB
    U1["Upload resume<br/><sub>PDF · DOCX</sub>"] --> U2{"Same file<br/>as current?"}
    U2 -- "yes" --> U5
    U2 -- "no" --> U3["Store + extract text<br/><sub>Storage · pdf-parse · mammoth</sub>"]
    U3 --> U4["Parse resume<br/><sub>Gemini · Zod</sub>"]
    U4 --> U5["Confirm details<br/><sub>roles · city · state · level</sub>"]
    U5 --> U6["Map roles<br/><sub>title_synonyms · Gemini fallback</sub>"]
  end

  subgraph NIGHT["🌙 Nightly ingestion"]
    direction TB
    N1["2am · Dispatch<br/><sub>one message per company</sub>"] --> N2["Fetch job boards<br/><sub>7 ATS · 1 req/s per board</sub>"]
    N2 --> N3["Filter<br/><sub>Australia · ≤ 20 days</sub>"]
    N3 --> N4["Dedupe + save<br/><sub>delete closed jobs</sub>"]
    N4 --> N5["Link known titles"]
    N5 --> N6["4am · Tag new titles<br/><sub>Gemini → ESCO · rank 1–5</sub>"]
  end

  subgraph MATCH["🎯 Matching"]
    direction TB
    M1[["score-matches<br/><sub>one run per user</sub>"]] --> M2["Select candidates<br/><sub>unscored · rank 1 → 5 until 50<br/>state → remote → newest</sub>"]
    M2 --> M3["Score vs resume<br/><sub>Gemini · 50 per call · cached profile</sub>"]
    M3 --> M4["Validate each score<br/><sub>Zod · drop bad items</sub>"]
    M4 --> M5[("job_matches")]
    M5 --> M6["Live feed<br/><sub>Supabase Realtime</sub>"]
  end

  U6 --> M1
  N6 -- "every confirmed user" --> M1

  classDef user fill:#E8F1FF,stroke:#3B82F6,stroke-width:1.5px,color:#0F172A
  classDef night fill:#F1EDFF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A
  classDef match fill:#E9F9F1,stroke:#10B981,stroke-width:1.5px,color:#0F172A
  classDef store fill:#FFF7E0,stroke:#F59E0B,stroke-width:1.5px,color:#0F172A
  classDef feed fill:#FFE9EC,stroke:#F43F5E,stroke-width:2px,color:#0F172A
  class U1,U2,U3,U4,U5,U6 user
  class N1,N2,N3,N4,N5,N6 night
  class M1,M2,M3,M4 match
  class M5 store
  class M6 feed
  style USER fill:#F8FAFF,stroke:#BFD4FB,stroke-width:1px,color:#1E3A8A
  style NIGHT fill:#FAF8FF,stroke:#D6CCFB,stroke-width:1px,color:#4C1D95
  style MATCH fill:#F6FDF9,stroke:#BCEBD6,stroke-width:1px,color:#065F46
```
