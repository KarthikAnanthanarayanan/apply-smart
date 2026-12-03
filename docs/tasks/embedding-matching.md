# Task: replace standard-title matching with direct embedding matching

Status: in review · Owner: Liam · Executor: Claude Code
Worktree: `~/apply-smart-embed`, branch `embedding-matching` (local commits, not pushed).

## Brief

Replace standard-title matching with direct embedding matching, then delete the old standard-title system.

Rules: work in a separate worktree, small local commits, no push. Confirm the profile-save change (0060) is on main
first. Don't change existing comments unless this task makes them wrong; list those instead of editing them. Never
hand-correct data: every data change is a migration or a re-runnable script. Use the next free migration number and
don't apply anything to live. Gemini is on the paid plan, so remove or raise the free-tier throttles and say where they
were. Embeddings always go in batched requests (the client's largest batch), with retry and backoff, within the paid
tier's published limits. No new Gemini generation calls: matching uses embeddings only.

Corrections (given during the task): no cache table for job titles. Each job stores its own embedding in
`jobs.title_embedding`, copied from an existing job with the same normalised title when there is one, so the embedding
API is called only for a title no job has yet. Users' titles go in a new `custom_titles` table (`title` text primary
key, the normalised title; `embedding vector(768) not null`; `created_at timestamptz default now()`), populated from
current `profiles.wanted_roles`, each distinct title embedded once and shared across users. The drop migration drops
the `titles` table entirely, with `title_synonyms`.

1. Job title embeddings: one normaliser (trim, lowercase, collapse whitespace); `jobs.title_embedding vector(768)`
   with an HNSW cosine index; each distinct title embedded once and copied onto every job with it; ingest embeds new
   titles only; `npm run backfill:title-embeddings` (batched, idempotent, resumable, `--dry-run` with the titles to
   embed, how many are covered already, batch count, time and cost). Run the dry run, then the real backfill against a
   local database built from all migrations, never live.
2. User title embeddings: embed each wanted title, with the same normaliser, once, when titles are confirmed or added.
3. Candidate selection in scoreMatches (as revised during the task): stale matches first; each title gets a minimum
   share, 250 split evenly across the user's titles, with no maximum; each title takes every open job without a
   `job_matches` row at `MATCH_CUTOFF` (0.75) or more, however many, and only when that's fewer than its share lowers
   its cut-off in 0.05 steps until its share is full or no ungraded jobs are left (no floor, no top-up); per-title
   queries run in parallel; merge keeping each job's highest similarity and its title, so no job is graded twice;
   no limit on grading requests a run, batches of about 50 graded in parallel (concurrency 4, configurable) with
   retry and backoff, each saved as it lands; store `job_matches.matched_title`; log each title's jobs taken and
   final cut-off, and the total graded. No ranks anywhere: order by cosine similarity only. `profiles.wanted_roles`
   stays an array; `custom_titles` is a standalone lookup.
4. Profile saves: an added title is embedded and queues the normal run; a removed title deletes, in one transaction
   and with no queue or Gemini call, the matches it found, except applied ones and jobs a remaining title reaches at
   `MATCH_CUTOFF` or more (which move to that title); details changes keep the stale-and-rescore behaviour; no
   relevant change queues nothing.
5. Stop using standard titles: scoring keys and score copying off `normalised_title` (`duplicate_key` or
   `content_hash`, say which and why); nothing in matching or scoring reads `normalised_title`, `title_synonyms` or
   `standard_titles`; the scoring prompt's "Wants:" is only the job's `matched_title`.
6. Feed: confirm Yours, More roles and Clicked hold.
7. Comparison report, read-only, on the local embedded data.
8. Delete the old standard-title system, back up what's dropped to CSV, one drop migration (not applied), keep
   `standard_titles` names as the roles field's autocomplete.

## Progress

- [x] Worktree created; profile-save change confirmed on main (faf48ce, 0060)
- [x] Part 1: title normalisation, migration, ingest, backfill script (dry run and local backfill below)
- [x] Part 2: user title embeddings
- [x] Part 3: per-title selection (revised: no floor, no top-up, no cap), parallel grading, `matched_title`
- [x] Part 4: profile-save title rules in embedding mode
- [x] Part 5: scoring keys and scoring prompt off standard titles
- [x] Part 6: feed rules confirmed
- [x] Part 7: comparison report pasted below
- [ ] Part 8: old system deleted, drop migration written (not applied), CSV backup taken
- [ ] Free-tier throttles removed
- [ ] Typecheck, formatting and all tests pass

### Backfill dry run

Live can't run the final dry run until 0063 is applied there (it reads `jobs.title_embedding` and `custom_titles`).
Run read-only against live before 0063 was rewritten, it found the same numbers: 14,774 jobs, 11,166 distinct
normalised titles, 11,089 embedded already in the titles cache, 77 to embed. The final script, against the local copy
below once 0063 had copied the cache's embeddings onto jobs and seeded `custom_titles`
(`npm run backfill:title-embeddings -- --dry-run`):

```
Dry run: nothing embedded or written. 14774 jobs.
Distinct normalised job titles:   11166
  with an embedding on their jobs: 11089
  to embed:                        77
Distinct titles users want:       3
  in custom_titles:                3
  to embed:                        0
Batches:                          1 of up to 80 titles
Time at 100 titles a minute: about 1 minute(s)
Cost: about 1616 tokens, US$0.0003 at US$0.2 per million
First 15: account executive - navigation solutions | affiliate network - psychologists, counsellors and psychotherapists, and social workers | analyst senior - external audit | apac partner enablement - onestream (design & build principal delivery manager) | assistant site manager - kalgoorlie | associate director, pricing, oncology (solid tumors) | clinical research associate ii - adelaide or perth | commissioning and warranty manager | control monitoring & testing (cmat) analyst - 1 year contractor | cook - mudgeeraba | coordinator | belgrave south | cse controller apac | customer care manager - home care | customer development manager (commercial sales) repco | customer sales & service - repco northam - casual
```

The batch is 80 at today's 100 texts a minute (`embedBatchSize` keeps a batch within the per-minute limit); with the
paid-tier defaults below it's 100, Gemini's most per request.

### Local backfill

A local database (`embed_check` in the `as-schema-check` container) built from migrations 0001 to 0062, live's rows
copied in read-only, then 0063 applied, as it will be on live. The first real run embedded the titles no job had; the
second found nothing to do:

```
Embedded 77/77 job titles, giving 77 jobs their title's embedding
Added 0 titles users want to custom_titles
Gave 349 matches the title nearest their job's
Jobs still without a title embedding: 0
Embedded 0/0 job titles, giving 0 jobs their title's embedding
Added 0 titles users want to custom_titles
Gave 0 matches the title nearest their job's
Jobs still without a title embedding: 0
```

### Comparison report

Read-only on the local database above, no Gemini calls (every title was embedded by the backfill). Live has only 2
confirmed users, so the 3 test personas whose roles differ from them are added. Existing matches are ignored in both
modes, so each shows everything it would offer; the old method is `match_candidates` topped up by
`related_candidates` (0061), as `scoreMatches` on main does it. Rerun after selection was revised (no floor, no top-up,
no cap).

14774 jobs, 11170 distinct titles, all embedded locally. Settings: MATCH_CUTOFF 0.75, no floor, each title at least its share of 250, no maximum. Existing matches ignored in both modes. 2 confirmed users and 3 personas.

#### 1. Per user

| User | Title | Jobs (picked / share) | Final cut-off | Embedding total | Reached 100 | Old method total | Both |
|:--|:--|--:|--:|--:|:--|--:|--:|
| User 1 (5b982b5a) | registered nurse | 332 / 125 | 0.75 | 370 | yes | 278 | 253 |
|  | graduate nurse | 247 / 125 | 0.75 |  |  |  |  |
| User 2 (b998dffb) | data analyst | 437 / 250 | 0.75 | 437 | yes | 100 | 74 |
| Persona: CS student | software engineer | 1212 / 125 | 0.75 | 1268 | yes | 257 | 214 |
|  | frontend developer | 320 / 125 | 0.75 |  |  |  |  |
| Persona: Electrician | electrician | 304 / 125 | 0.75 | 471 | yes | 100 | 96 |
|  | leading hand electrician | 325 / 125 | 0.75 |  |  |  |  |
| Persona: Graduate civil engineer | graduate civil engineer | 410 / 125 | 0.75 | 892 | yes | 168 | 107 |
|  | civil engineer | 825 / 125 | 0.75 |  |  |  |  |

#### 2. The 3 users where the methods differ most

##### Persona: Graduate civil engineer: Graduate Civil Engineer, Civil Engineer

Overlap: 107 in both; 785 only embedding (of 892); 61 only the old method (of 168). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Graduate Engineer | Eptec | 0.945 | graduate civil engineer |
| Graduate Engineer | Robert Bird Group | 0.945 | graduate civil engineer |
| Graduate Engineer | Jci | 0.945 | graduate civil engineer |
| Graduate Engineer | Robert Bird Group | 0.945 | graduate civil engineer |
| Graduate Engineer | Jci | 0.945 | graduate civil engineer |
| Graduate Engineer | Motorola Solutions | 0.945 | graduate civil engineer |
| Graduate Project Engineer | Fugro | 0.917 | graduate civil engineer |
| Graduate Geotechnical Engineer | Ingérop | 0.907 | graduate civil engineer |
| Engineer | Culture Amp | 0.883 | civil engineer |
| Engineer | GenesisCare | 0.883 | civil engineer |
| Engineer | GenesisCare | 0.883 | civil engineer |
| Civil Designer | Kellogg Brown & Root | 0.877 | civil engineer |
| Civil Designer | Kellogg Brown & Root | 0.877 | civil engineer |
| Civil Designer | Colliers | 0.877 | civil engineer |
| Structural Engineer | AECOM | 0.876 | civil engineer |
| Structural Engineer | Colliers | 0.876 | civil engineer |
| Structural Engineer | Kellogg Brown & Root | 0.876 | civil engineer |
| Graduate Software Engineer | Neara | 0.875 | graduate civil engineer |
| Construction Engineer (Structures) | Robert Bird Group | 0.872 | civil engineer |
| Graduate Engineer - HVAC | Jci | 0.871 | graduate civil engineer |

Only the old method finds: 61 (the 15 most and 15 least similar shown)

By similarity: 0.70+: 59, 0.65+: 2

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| RELOCATION OPPORTUNITY: Senior Water Infrastructure Engineers | AECOM | 0.742 |
| RELOCATION OPPORTUNITY: Senior Water Infrastructure Engineers | AECOM | 0.742 |
| Technical Director – Water Infrastructure Networks | AECOM | 0.742 |
| Technical Director Ports & Maritime | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Environmental Planner | AECOM | 0.739 |
| Senior Lead Planner (Mount Waverley) | Danaher | 0.708 |
| Technical Director Aviation | AECOM | 0.706 |
| Associate Director, Water | AtkinsRealis | 0.704 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Design Management, Nuclear Facilities & Buildings (Relocate to Australia) | AECOM | 0.700 |
| Established Planner - 12 Month Max Term Contract | THE ICONIC | 0.700 |
| Health Facility Planner/Senior Health Facility Planner | Turner & Townsend | 0.695 |
| Occupancy Planner | JLL | 0.684 |

##### User 2 (b998dffb): Data Analyst

Overlap: 74 in both; 363 only embedding (of 437); 26 only the old method (of 100). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Senior Data Analyst | Airtasker | 0.917 | data analyst |
| Senior Data Analyst | Easygo | 0.917 | data analyst |
| Business Intelligence Analyst | IMC | 0.885 | data analyst |
| Business Analyst | City of Stirling | 0.881 | data analyst |
| Business Analyst | Qantas Group | 0.881 | data analyst |
| Business Analyst | Property Me | 0.881 | data analyst |
| Business Analyst | LGT | 0.881 | data analyst |
| Business Analyst | Leidos | 0.881 | data analyst |
| Business Analyst | Sandvik | 0.881 | data analyst |
| Business Analyst | Infosys Singapore & Australia | 0.881 | data analyst |
| Business Analyst | Unisys | 0.881 | data analyst |
| Data Engineer | Maincode | 0.867 | data analyst |
| Data Engineer | Infosys Singapore & Australia | 0.867 | data analyst |
| Data Engineer | NTT | 0.867 | data analyst |
| Product Analyst | Tripledot Studios | 0.865 | data analyst |
| Financial Analyst | Weir | 0.854 | data analyst |
| System Analyst | Accenture | 0.854 | data analyst |
| Finance Analyst | Stryker | 0.851 | data analyst |
| Finance Analyst | Universal Music Group | 0.851 | data analyst |
| Finance Analyst | Amer Sports | 0.851 | data analyst |

Only the old method finds: 26

By similarity: 0.70+: 20, 0.65+: 6

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Senior Data Scientist - AI Technical Solutions | Quantium | 0.750 |
| Lv3 Business Improvement & Data Analytics Specialist - AWSPO | Amentum | 0.745 |
| Senior Workforce & Resourcing Analyst | Quantium | 0.741 |
| Applications and Access Control Analyst (Assistant Vice President) | Citigroup | 0.741 |
| Fraud and Scams Network Search Senior Analyst | Commonwealth Bank of Australia | 0.738 |
| MDR Analyst, Unit 42 | Palo Alto Networks | 0.738 |
| Senior Data Governance Specialist -12 Month Fixed Term | ING | 0.738 |
| ILS Analyst (LSAR) | Kellogg Brown & Root | 0.737 |
| Senior/Staff Data Scientist (Power Flows) | Gridsight | 0.737 |
| RF Analyst and Operator, Senior | Booz Allen Hamilton | 0.735 |
| Executive Manager, Group Practice Lead, Data Science and AI | Commonwealth Bank of Australia | 0.734 |
| Data Scientist – Computer Vision / AI Manipulation Detection (Risk AI) | Binance | 0.733 |
| Senior Data Scientist, ML, NLP, GenAI, Agentic AI | Commonwealth Bank of Australia | 0.730 |
| Senior Consultant – Data Engineer | Melbourne | Altis | 0.729 |
| Test & Data Collection Enablement Lead | Arkeus | 0.720 |
| Analyst, Falcon Complete (Remote, AUS) | CrowdStrike | 0.720 |
| Senior Manager, Applied AI & Data Science (Institutional Banking) | Commonwealth Bank of Australia | 0.718 |
| Senior Incidents and Complaints Analyst | Apex Group | 0.717 |
| LLM Data Scientist/Algorithm Engineer (Top Talent Program) | Binance | 0.716 |
| Tech Lead Audience Analytics and Insights | News Corp Australia | 0.711 |
| Senior Specialist, Synthetic Users | ResMed | 0.696 |
| Senior Change & Incident Analyst, Operations Service Management, APAC | Vantage | 0.682 |
| Reporting Lead | Defence & Infrastructure | Turner & Townsend | 0.681 |
| FY27 ANZ Early Careers Analyst Referrals | Accenture | 0.666 |
| Lead Applied Scientist, Neurips APAC | Mistral | 0.663 |
| Lead AI Deployment Strategist, Neurips APAC | Mistral | 0.656 |

##### Persona: CS student: Software Engineer, Frontend Developer

Overlap: 214 in both; 1054 only embedding (of 1268); 43 only the old method (of 257). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Software Engineer | ResMed | 1.000 | software engineer |
| Software Engineer | ResMed | 1.000 | software engineer |
| Software Engineer | Leidos | 1.000 | software engineer |
| Software Engineer | Leidos | 1.000 | software engineer |
| Software Engineer | LGT | 1.000 | software engineer |
| Software Engineer | LEAP Legal Software | 1.000 | software engineer |
| Senior Software Engineer | Powerline | 0.920 | software engineer |
| Senior Software Engineer | Magentus | 0.920 | software engineer |
| Senior Software Engineer | ServiceNow | 0.920 | software engineer |
| Senior Software Engineer | Leidos | 0.920 | software engineer |
| Senior Software Engineer | Paradino | 0.920 | software engineer |
| Software Engineer I | Flywire | 0.914 | software engineer |
| Digital Software Engineer | ASX | 0.905 | software engineer |
| Advance Software Engineer | Infosys Singapore & Australia | 0.900 | software engineer |
| Software Engineer - AI | Lendi Group | 0.899 | software engineer |
| Backend Software Engineer | Megaport | 0.899 | software engineer |
| Full Stack Developer | SLR Consulting | 0.881 | frontend developer |
| Engineer | Culture Amp | 0.880 | software engineer |
| Engineer | GenesisCare | 0.880 | software engineer |
| Engineer | GenesisCare | 0.880 | software engineer |

Only the old method finds: 43 (the 15 most and 15 least similar shown)

By similarity: 0.70+: 39, 0.65+: 4

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Transformation Success Engineer (DevSecOps) | Palo Alto Networks | 0.749 |
| Senior ML Platform Engineer, Robotics | Andromeda Robotics | 0.749 |
| Lead Engineer - Internal AI Accelerator Squad | Xero | 0.749 |
| Senior Solutions Engineer, EPM | Magnitudesoftware | 0.746 |
| Internship for a Software Engineer (Algorithms) - Newcastle based | Advanced Navigation | 0.746 |
| Staff Platform Engineer - Cloud Foundations | Commonwealth Bank of Australia | 0.746 |
| Site Reliability Engineer (Australia, Remote) | Axon | 0.746 |
| Forward Deployed Engineer Lead (Principal Applied AI Engineer) | Avanade | 0.743 |
| Senior/Lead Full Stack Engineer - MeshMesh | Salesforce | 0.742 |
| Microservices AI Senior Developer | World Vision | 0.742 |
| Enterprise Solutions Engineer, Melbourne | Verkada | 0.739 |
| Graduate Site Reliability Engineer (Australia) | Axon | 0.739 |
| Senior AI Infrastructure Engineer, Kubernetes | Firmus Technologies | 0.737 |
| Applied AI Specialist, Legal Engineering | Legora | 0.736 |
| Lead Forward Deployed Engineer – Migration | Snowflake | 0.735 |
| iOS Developer - AI Finance Agent | BJAK | 0.723 |
| Staff Site Reliability Engineer - AUS | Teleport | 0.722 |
| Trading Systems Engineer, Linux Operating System's - 12MFTC | ASX | 0.719 |
| Platform Migration Engineer- AU Citizen with Security Clearance | Accenture | 0.714 |
| Application Integration & DevOps Engineer- AU Citizen with Security Clearance | Accenture | 0.713 |
| Intermediate and Senior Guidewire Developers – Australia and New Zealand | Tenzing | 0.709 |
| Forward Deployed Engineer / On-Device ML | Speech AI Startup | Android & Qualcomm | Jobgether | 0.706 |
| Applied AI Engineer, Proof of Values, Neurips APAC | Mistral | 0.706 |
| Senior Managing Consultant – Data Engineer - (Databricks)| Brisbane | Altis | 0.705 |
| Applied AI, Technical Lead, Forward Deployed AI Engineer, Neurips APAC | Mistral | 0.702 |
| .NET Blazor Developer- AU Citizen with Security Clearance | Accenture | 0.701 |
| Intern, Quantum Architecture | PsiQuantum | 0.697 |
| AI & Automation Builder | Orange Sky Australia | 0.694 |
| Systems Developer - GPC Asia Pacific - Rowville | GPC | 0.681 |
| AI Deployment Strategist, Industrial Engineering / Physics, Neurips APAC | Mistral | 0.671 |

#### 3. Similarity histogram, every embedding-mode candidate

| Bucket | Jobs |
|:--|--:|
| 1.00 to 1.05 | 140 |
| 0.95 to 1.00 | 1 |
| 0.90 to 0.95 | 43 |
| 0.85 to 0.90 | 224 |
| 0.80 to 0.85 | 769 |
| 0.75 to 0.80 | 2261 |

Jobs only the old method finds, by their best embedding similarity: 0.70+: 145, 0.65+: 14

#### Evidence for the cut-offs: what each band below 0.80 holds, from every job (most common titles)

User 1 (5b982b5a) (Registered Nurse, Graduate Nurse):
- 0.75 to 0.80: 128 jobs. nursing assistant; graduate mixed animal veterinarian; veterinary nurse; occupational therapist; resident medical officer; care manager; casual nurse trainer/educator; clinical associate
- 0.70 to 0.75: 729 jobs. personal carer; driver; room attendant; chef; sales representative; software engineer; physiotherapist; electrician
- 0.65 to 0.70: 5081 jobs. storeperson; account manager; cleaner; project manager; cook; store manager; assistant store manager; business development manager
- 0.60 to 0.65: 6875 jobs. rental sales agent; parts interpreter; casual sales assistant; casual instructor - teach kids coding and creativity; qualified teacher - holiday camp leadership role; internal sales; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver

User 2 (b998dffb) (Data Analyst):
- 0.75 to 0.80: 291 jobs. software engineer; customer service representative; accountant; marketing manager; full stack developer; principal data engineer; research associate; rf analyst and operator
- 0.70 to 0.75: 2721 jobs. account manager; cleaner; project manager; store manager; assistant store manager; business development manager; enterprise account executive; account executive
- 0.65 to 0.70: 6583 jobs. registered nurse; rental sales agent; parts interpreter; storeperson; casual sales assistant; casual instructor - teach kids coding and creativity; cook; guest service agent
- 0.60 to 0.65: 3476 jobs. personal carer; qualified teacher - holiday camp leadership role; registered nurse - casual; agitator driver; casual relief; specialised carer - home care; work at home focus group panel. call centre agent experience not required; coal quality tester

Persona: CS student (Software Engineer, Frontend Developer):
- 0.75 to 0.80: 834 jobs. project manager; business development representative; sales development representative; senior project manager; senior project engineer; business analyst; chief engineer; sales executive
- 0.70 to 0.75: 2871 jobs. registered nurse; account manager; store manager; business development manager; enterprise account executive; account executive; driver; chef
- 0.65 to 0.70: 6071 jobs. rental sales agent; personal carer; parts interpreter; storeperson; casual sales assistant; cleaner; casual instructor - teach kids coding and creativity; cook
- 0.60 to 0.65: 3206 jobs. qualified teacher - holiday camp leadership role; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver; casual relief; specialised carer - home care; part-time work at home research panelist. ideal for office assistant.; part-time/full-time research panel. entry level. receptionist or typist welcome; remote work from home market research. ideal for customer service representative

Persona: Electrician (Electrician, Leading Hand Electrician):
- 0.75 to 0.80: 344 jobs. service technician; field service technician; maintenance fitter; maintenance manager; hvac service technician; maintenance supervisor; maintenance technician; trades assistant
- 0.70 to 0.75: 2701 jobs. registered nurse; storeperson; account manager; cleaner; project manager; cook; qualified teacher - holiday camp leadership role; store manager
- 0.65 to 0.70: 6810 jobs. rental sales agent; personal carer; parts interpreter; casual sales assistant; assistant store manager; enterprise account executive; guest service agent; account executive
- 0.60 to 0.65: 3919 jobs. casual instructor - teach kids coding and creativity; casual relief; part-time/full-time research panel. entry level. receptionist or typist welcome; coal quality tester; dementia support coach; dementia consultant; sales consultant - healthcare; in-store mortgage broker

Persona: Graduate civil engineer (Graduate Civil Engineer, Civil Engineer):
- 0.75 to 0.80: 664 jobs. project manager; systems engineer; senior software engineer; chief engineer; staff software engineer; engineering manager; network engineer; senior systems engineer
- 0.70 to 0.75: 2573 jobs. registered nurse; business development manager; account executive; driver; chef; senior project manager; assistant manager; physiotherapist
- 0.65 to 0.70: 6564 jobs. rental sales agent; personal carer; parts interpreter; storeperson; account manager; casual sales assistant; cleaner; cook
- 0.60 to 0.65: 3838 jobs. casual instructor - teach kids coding and creativity; qualified teacher - holiday camp leadership role; internal sales; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver; casual relief; specialised carer - home care; part-time work at home research panelist. ideal for office assistant.

Jobs each title reaches at each cut-off, from every job (no existing matches left out):

```
          title           | at_75 | at_80 | at_85 
--------------------------+-------+-------+-------
 civil engineer           |   825 |   200 |    39
 data analyst             |   437 |   146 |    33
 electrician              |   304 |    94 |    47
 frontend developer       |   320 |    56 |     6
 graduate civil engineer  |   410 |    95 |    40
 graduate nurse           |   247 |   134 |     0
 leading hand electrician |   325 |    81 |     8
 registered nurse         |   332 |   223 |   155
 software engineer        |  1212 |   428 |    98
(9 rows)
```

#### 4. Recommended MATCH_CUTOFF

**MATCH_CUTOFF 0.80** (the code keeps 0.75, as the brief set, until you decide). There's no floor to recommend now:
a title steps below its cut-off only to fill its share.

- With no cap, the cut-off sets the cost. At 0.75 a first run grades 370 to 1,268 jobs per user here (8 to 26 scoring
  requests of 50); at 0.80 every title still fills its share, stepping down where it must (data analyst 146 then
  0.75 for the rest, electrician 94, frontend developer 56), for roughly 250 to 550 jobs per user.
- 0.75 to 0.80 is mixed: nursing assistant, veterinary nurse and occupational therapist for the nurse, service
  technician and maintenance fitter for the electrician (related), but software engineer and customer service
  representative for the data analyst, and project manager for the civil engineer (not).
- 0.80 and up is consistently on target (senior data analyst, business analyst, data engineer, BI analyst for the data
  analyst; structural engineer, civil designer for the civil engineer).
- Below 0.75 is other occupations: for every user, 9,000 to 13,000 of the 14,774 jobs sit between 0.60 and 0.75, and
  their commonest titles are cleaner, driver, chef, storeperson and account manager.

Findings no cut-off fixes:

- Title embeddings weigh modifiers heavily: "graduate civil engineer" reaches Graduate Engineer at Motorola Solutions
  (0.945) and "graduate nurse" reaches Graduate Engineer and Graduate Accountant (about 0.81 to 0.83) before Enrolled
  Nurse (about 0.73); a bare "Engineer" (0.88) reaches software and civil engineers alike. This is the main source of
  off-target jobs; it needs the job's description in the embedding or a second signal, not a different threshold.
- What only the old method finds is mostly below 0.75: jobs whose ad fits but whose title is far ("Enrolled Nurse"
  0.70 to 0.73, "RN Level 1" 0.73).

## Live comparison (3 December 2026, before 0064)

Run read-only on live after 0061 to 0063 and the backfill, with compareMatching.ts from 6ece1e9 (deleted since) in a
read-only transaction, no Gemini calls. It matches the local rerun above: every title ends at 0.75, and the cut-off
evidence is the same.

14774 jobs, 11170 distinct titles, all embedded locally. Settings: MATCH_CUTOFF 0.75, no floor, each title at least its share of 250, no maximum. Existing matches ignored in both modes. 2 confirmed users and 3 personas.

### 1. Per user

| User | Title | Jobs (picked / share) | Final cut-off | Embedding total | Reached 100 | Old method total | Both |
|:--|:--|--:|--:|--:|:--|--:|--:|
| User 1 (5b982b5a) | registered nurse | 332 / 125 | 0.75 | 370 | yes | 278 | 253 |
|  | graduate nurse | 247 / 125 | 0.75 |  |  |  |  |
| User 2 (b998dffb) | data analyst | 437 / 250 | 0.75 | 437 | yes | 100 | 74 |
| Persona: CS student | software engineer | 1211 / 125 | 0.75 | 1267 | yes | 257 | 214 |
|  | frontend developer | 320 / 125 | 0.75 |  |  |  |  |
| Persona: Electrician | electrician | 304 / 125 | 0.75 | 471 | yes | 100 | 96 |
|  | leading hand electrician | 325 / 125 | 0.75 |  |  |  |  |
| Persona: Graduate civil engineer | graduate civil engineer | 410 / 125 | 0.75 | 892 | yes | 168 | 107 |
|  | civil engineer | 825 / 125 | 0.75 |  |  |  |  |

### 2. The 3 users where the methods differ most

#### Persona: Graduate civil engineer: Graduate Civil Engineer, Civil Engineer

Overlap: 107 in both; 785 only embedding (of 892); 61 only the old method (of 168). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Graduate Engineer | Eptec | 0.945 | graduate civil engineer |
| Graduate Engineer | Robert Bird Group | 0.945 | graduate civil engineer |
| Graduate Engineer | Jci | 0.945 | graduate civil engineer |
| Graduate Engineer | Robert Bird Group | 0.945 | graduate civil engineer |
| Graduate Engineer | Jci | 0.945 | graduate civil engineer |
| Graduate Engineer | Motorola Solutions | 0.945 | graduate civil engineer |
| Graduate Project Engineer | Fugro | 0.917 | graduate civil engineer |
| Graduate Geotechnical Engineer | Ingérop | 0.907 | graduate civil engineer |
| Engineer | Culture Amp | 0.883 | civil engineer |
| Engineer | GenesisCare | 0.883 | civil engineer |
| Engineer | GenesisCare | 0.883 | civil engineer |
| Civil Designer | Kellogg Brown & Root | 0.877 | civil engineer |
| Civil Designer | Kellogg Brown & Root | 0.877 | civil engineer |
| Civil Designer | Colliers | 0.877 | civil engineer |
| Structural Engineer | AECOM | 0.876 | civil engineer |
| Structural Engineer | Colliers | 0.876 | civil engineer |
| Structural Engineer | Kellogg Brown & Root | 0.876 | civil engineer |
| Graduate Software Engineer | Neara | 0.875 | graduate civil engineer |
| Construction Engineer (Structures) | Robert Bird Group | 0.872 | civil engineer |
| Graduate Engineer - HVAC | Jci | 0.871 | graduate civil engineer |

Only the old method finds: 61 (the 15 most and 15 least similar shown)

By similarity: 0.70+: 59, 0.65+: 2

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| Senior Water Resources Engineer - Flooding & Drainage (Relocate to Rockhampton or Mackay!) | AECOM | 0.748 |
| RELOCATION OPPORTUNITY: Senior Water Infrastructure Engineers | AECOM | 0.742 |
| RELOCATION OPPORTUNITY: Senior Water Infrastructure Engineers | AECOM | 0.742 |
| Technical Director – Water Infrastructure Networks | AECOM | 0.742 |
| Technical Director Ports & Maritime | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Senior Water Resources Engineer - Relocate to Townsville! | AECOM | 0.740 |
| Environmental Planner | AECOM | 0.739 |
| Senior Lead Planner (Mount Waverley) | Danaher | 0.708 |
| Technical Director Aviation | AECOM | 0.706 |
| Associate Director, Water | AtkinsRealis | 0.704 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Water Treatment | AECOM | 0.703 |
| Technical Director - Design Management, Nuclear Facilities & Buildings (Relocate to Australia) | AECOM | 0.700 |
| Established Planner - 12 Month Max Term Contract | THE ICONIC | 0.700 |
| Health Facility Planner/Senior Health Facility Planner | Turner & Townsend | 0.695 |
| Occupancy Planner | JLL | 0.684 |

#### User 2 (b998dffb): Data Analyst

Overlap: 74 in both; 363 only embedding (of 437); 26 only the old method (of 100). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Senior Data Analyst | Airtasker | 0.917 | data analyst |
| Senior Data Analyst | Easygo | 0.917 | data analyst |
| Business Intelligence Analyst | IMC | 0.885 | data analyst |
| Business Analyst | City of Stirling | 0.881 | data analyst |
| Business Analyst | Qantas Group | 0.881 | data analyst |
| Business Analyst | Property Me | 0.881 | data analyst |
| Business Analyst | LGT | 0.881 | data analyst |
| Business Analyst | Leidos | 0.881 | data analyst |
| Business Analyst | Sandvik | 0.881 | data analyst |
| Business Analyst | Infosys Singapore & Australia | 0.881 | data analyst |
| Business Analyst | Unisys | 0.881 | data analyst |
| Data Engineer | Maincode | 0.867 | data analyst |
| Data Engineer | Infosys Singapore & Australia | 0.867 | data analyst |
| Data Engineer | NTT | 0.867 | data analyst |
| Product Analyst | Tripledot Studios | 0.865 | data analyst |
| Financial Analyst | Weir | 0.854 | data analyst |
| System Analyst | Accenture | 0.854 | data analyst |
| Finance Analyst | Stryker | 0.851 | data analyst |
| Finance Analyst | Universal Music Group | 0.851 | data analyst |
| Finance Analyst | Amer Sports | 0.851 | data analyst |

Only the old method finds: 26

By similarity: 0.70+: 20, 0.65+: 6

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Senior Data Scientist - AI Technical Solutions | Quantium | 0.750 |
| Lv3 Business Improvement & Data Analytics Specialist - AWSPO | Amentum | 0.745 |
| Senior Workforce & Resourcing Analyst | Quantium | 0.741 |
| Applications and Access Control Analyst (Assistant Vice President) | Citigroup | 0.741 |
| Fraud and Scams Network Search Senior Analyst | Commonwealth Bank of Australia | 0.738 |
| MDR Analyst, Unit 42 | Palo Alto Networks | 0.738 |
| Senior Data Governance Specialist -12 Month Fixed Term | ING | 0.738 |
| ILS Analyst (LSAR) | Kellogg Brown & Root | 0.737 |
| Senior/Staff Data Scientist (Power Flows) | Gridsight | 0.737 |
| RF Analyst and Operator, Senior | Booz Allen Hamilton | 0.735 |
| Executive Manager, Group Practice Lead, Data Science and AI | Commonwealth Bank of Australia | 0.734 |
| Data Scientist – Computer Vision / AI Manipulation Detection (Risk AI) | Binance | 0.733 |
| Senior Data Scientist, ML, NLP, GenAI, Agentic AI | Commonwealth Bank of Australia | 0.730 |
| Senior Consultant – Data Engineer | Melbourne | Altis | 0.729 |
| Test & Data Collection Enablement Lead | Arkeus | 0.720 |
| Analyst, Falcon Complete (Remote, AUS) | CrowdStrike | 0.720 |
| Senior Manager, Applied AI & Data Science (Institutional Banking) | Commonwealth Bank of Australia | 0.718 |
| Senior Incidents and Complaints Analyst | Apex Group | 0.717 |
| LLM Data Scientist/Algorithm Engineer (Top Talent Program) | Binance | 0.716 |
| Tech Lead Audience Analytics and Insights | News Corp Australia | 0.711 |
| Senior Specialist, Synthetic Users | ResMed | 0.696 |
| Senior Change & Incident Analyst, Operations Service Management, APAC | Vantage | 0.682 |
| Reporting Lead | Defence & Infrastructure | Turner & Townsend | 0.681 |
| FY27 ANZ Early Careers Analyst Referrals | Accenture | 0.666 |
| Lead Applied Scientist, Neurips APAC | Mistral | 0.663 |
| Lead AI Deployment Strategist, Neurips APAC | Mistral | 0.656 |

#### Persona: CS student: Software Engineer, Frontend Developer

Overlap: 214 in both; 1053 only embedding (of 1267); 43 only the old method (of 257). Lowest similarity used 0.750.

Top 20 only embedding finds:

| Title | Company | Similarity | Matched title |
|:--|:--|--:|:--|
| Software Engineer | ResMed | 1.000 | software engineer |
| Software Engineer | ResMed | 1.000 | software engineer |
| Software Engineer | Leidos | 1.000 | software engineer |
| Software Engineer | Leidos | 1.000 | software engineer |
| Software Engineer | LGT | 1.000 | software engineer |
| Software Engineer | LEAP Legal Software | 1.000 | software engineer |
| Senior Software Engineer | Powerline | 0.920 | software engineer |
| Senior Software Engineer | Magentus | 0.920 | software engineer |
| Senior Software Engineer | ServiceNow | 0.920 | software engineer |
| Senior Software Engineer | Leidos | 0.920 | software engineer |
| Senior Software Engineer | Paradino | 0.920 | software engineer |
| Software Engineer I | Flywire | 0.914 | software engineer |
| Digital Software Engineer | ASX | 0.905 | software engineer |
| Advance Software Engineer | Infosys Singapore & Australia | 0.900 | software engineer |
| Software Engineer - AI | Lendi Group | 0.899 | software engineer |
| Backend Software Engineer | Megaport | 0.899 | software engineer |
| Full Stack Developer | SLR Consulting | 0.881 | frontend developer |
| Engineer | Culture Amp | 0.880 | software engineer |
| Engineer | GenesisCare | 0.880 | software engineer |
| Engineer | GenesisCare | 0.880 | software engineer |

Only the old method finds: 43 (the 15 most and 15 least similar shown)

By similarity: 0.70+: 39, 0.65+: 4

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Transformation Success Engineer (DevSecOps) | Palo Alto Networks | 0.749 |
| Senior ML Platform Engineer, Robotics | Andromeda Robotics | 0.749 |
| Lead Engineer - Internal AI Accelerator Squad | Xero | 0.749 |
| Senior Solutions Engineer, EPM | Magnitudesoftware | 0.746 |
| Internship for a Software Engineer (Algorithms) - Newcastle based | Advanced Navigation | 0.746 |
| Staff Platform Engineer - Cloud Foundations | Commonwealth Bank of Australia | 0.746 |
| Site Reliability Engineer (Australia, Remote) | Axon | 0.746 |
| Forward Deployed Engineer Lead (Principal Applied AI Engineer) | Avanade | 0.743 |
| Senior/Lead Full Stack Engineer - MeshMesh | Salesforce | 0.742 |
| Microservices AI Senior Developer | World Vision | 0.742 |
| Enterprise Solutions Engineer, Melbourne | Verkada | 0.739 |
| Graduate Site Reliability Engineer (Australia) | Axon | 0.739 |
| Senior AI Infrastructure Engineer, Kubernetes | Firmus Technologies | 0.737 |
| Applied AI Specialist, Legal Engineering | Legora | 0.736 |
| Lead Forward Deployed Engineer – Migration | Snowflake | 0.735 |
| iOS Developer - AI Finance Agent | BJAK | 0.723 |
| Staff Site Reliability Engineer - AUS | Teleport | 0.722 |
| Trading Systems Engineer, Linux Operating System's - 12MFTC | ASX | 0.719 |
| Platform Migration Engineer- AU Citizen with Security Clearance | Accenture | 0.714 |
| Application Integration & DevOps Engineer- AU Citizen with Security Clearance | Accenture | 0.713 |
| Intermediate and Senior Guidewire Developers – Australia and New Zealand | Tenzing | 0.709 |
| Forward Deployed Engineer / On-Device ML | Speech AI Startup | Android & Qualcomm | Jobgether | 0.706 |
| Applied AI Engineer, Proof of Values, Neurips APAC | Mistral | 0.706 |
| Senior Managing Consultant – Data Engineer - (Databricks)| Brisbane | Altis | 0.705 |
| Applied AI, Technical Lead, Forward Deployed AI Engineer, Neurips APAC | Mistral | 0.702 |
| .NET Blazor Developer- AU Citizen with Security Clearance | Accenture | 0.701 |
| Intern, Quantum Architecture | PsiQuantum | 0.697 |
| AI & Automation Builder | Orange Sky Australia | 0.694 |
| Systems Developer - GPC Asia Pacific - Rowville | GPC | 0.681 |
| AI Deployment Strategist, Industrial Engineering / Physics, Neurips APAC | Mistral | 0.671 |

### 3. Similarity histogram, every embedding-mode candidate

| Bucket | Jobs |
|:--|--:|
| 1.00 to 1.05 | 140 |
| 0.95 to 1.00 | 1 |
| 0.90 to 0.95 | 43 |
| 0.85 to 0.90 | 224 |
| 0.80 to 0.85 | 769 |
| 0.75 to 0.80 | 2260 |

Jobs only the old method finds, by their best embedding similarity: 0.70+: 145, 0.65+: 14

### Evidence for the cut-offs: what each band below 0.80 holds, from every job (most common titles)

User 1 (5b982b5a) (Registered Nurse, Graduate Nurse):
- 0.75 to 0.80: 128 jobs. nursing assistant; graduate mixed animal veterinarian; veterinary nurse; occupational therapist; resident medical officer; care manager; casual nurse trainer/educator; clinical associate
- 0.70 to 0.75: 729 jobs. personal carer; driver; room attendant; chef; sales representative; software engineer; physiotherapist; electrician
- 0.65 to 0.70: 5081 jobs. storeperson; account manager; cleaner; project manager; cook; store manager; assistant store manager; business development manager
- 0.60 to 0.65: 6875 jobs. rental sales agent; parts interpreter; casual sales assistant; casual instructor - teach kids coding and creativity; qualified teacher - holiday camp leadership role; internal sales; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver

User 2 (b998dffb) (Data Analyst):
- 0.75 to 0.80: 291 jobs. software engineer; customer service representative; accountant; marketing manager; full stack developer; principal data engineer; research associate; rf analyst and operator
- 0.70 to 0.75: 2721 jobs. account manager; cleaner; project manager; store manager; assistant store manager; business development manager; enterprise account executive; account executive
- 0.65 to 0.70: 6583 jobs. registered nurse; rental sales agent; parts interpreter; storeperson; casual sales assistant; casual instructor - teach kids coding and creativity; cook; guest service agent
- 0.60 to 0.65: 3475 jobs. personal carer; qualified teacher - holiday camp leadership role; registered nurse - casual; agitator driver; casual relief; specialised carer - home care; work at home focus group panel. call centre agent experience not required; coal quality tester

Persona: CS student (Software Engineer, Frontend Developer):
- 0.75 to 0.80: 833 jobs. project manager; business development representative; sales development representative; senior project manager; senior project engineer; business analyst; chief engineer; sales executive
- 0.70 to 0.75: 2872 jobs. registered nurse; account manager; store manager; business development manager; enterprise account executive; account executive; driver; chef
- 0.65 to 0.70: 6073 jobs. rental sales agent; personal carer; parts interpreter; storeperson; casual sales assistant; cleaner; casual instructor - teach kids coding and creativity; cook
- 0.60 to 0.65: 3204 jobs. qualified teacher - holiday camp leadership role; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver; casual relief; specialised carer - home care; part-time work at home research panelist. ideal for office assistant.; part-time/full-time research panel. entry level. receptionist or typist welcome; remote work from home market research. ideal for customer service representative

Persona: Electrician (Electrician, Leading Hand Electrician):
- 0.75 to 0.80: 344 jobs. service technician; field service technician; maintenance fitter; maintenance manager; hvac service technician; maintenance supervisor; maintenance technician; trades assistant
- 0.70 to 0.75: 2701 jobs. registered nurse; storeperson; account manager; cleaner; project manager; cook; qualified teacher - holiday camp leadership role; store manager
- 0.65 to 0.70: 6810 jobs. rental sales agent; personal carer; parts interpreter; casual sales assistant; assistant store manager; enterprise account executive; guest service agent; account executive
- 0.60 to 0.65: 3919 jobs. casual instructor - teach kids coding and creativity; casual relief; part-time/full-time research panel. entry level. receptionist or typist welcome; coal quality tester; dementia support coach; dementia consultant; sales consultant - healthcare; in-store mortgage broker

Persona: Graduate civil engineer (Graduate Civil Engineer, Civil Engineer):
- 0.75 to 0.80: 664 jobs. project manager; systems engineer; senior software engineer; chief engineer; staff software engineer; engineering manager; network engineer; senior systems engineer
- 0.70 to 0.75: 2573 jobs. registered nurse; business development manager; account executive; driver; chef; senior project manager; assistant manager; physiotherapist
- 0.65 to 0.70: 6564 jobs. rental sales agent; personal carer; parts interpreter; storeperson; account manager; casual sales assistant; cleaner; cook
- 0.60 to 0.65: 3838 jobs. casual instructor - teach kids coding and creativity; qualified teacher - holiday camp leadership role; internal sales; remote online consumer research panelist (part-time) - data entry clerk welcome; agitator driver; casual relief; specialised carer - home care; part-time work at home research panelist. ideal for office assistant.
