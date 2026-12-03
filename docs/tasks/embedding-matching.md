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
3. Candidate selection in scoreMatches: stale matches first; the 250 places split evenly across the user's titles,
   each taking its nearest open jobs without a `job_matches` row at `MATCH_CUTOFF` (0.75) or more, stepping down by
   0.05 to `MATCH_FLOOR` (0.60) while short; merge keeping each job's highest similarity and its title; top up to
   `MIN_SCORED_JOBS` (100) from any title's next nearest at or above the floor; never more than 250; store
   `job_matches.matched_title`; log jobs per title, final cut-offs, top-ups and the lowest similarity.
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
- [x] Part 3: per-title selection, merge, minimum 100, `matched_title`
- [x] Part 4: profile-save title rules in embedding mode
- [x] Part 5: scoring keys and scoring prompt off standard titles
- [x] Part 6: feed rules confirmed
- [x] Part 7: comparison report pasted below
- [ ] Part 8: old system deleted, drop migration written (not applied), CSV backup taken
- [ ] Free-tier throttles removed
- [ ] Typecheck, formatting and all tests pass

### Backfill dry run

Against live, read-only (`npm run backfill:title-embeddings -- --dry-run`):

```
Dry run: nothing embedded or written. 14774 jobs.
Distinct normalised job titles: 11166
Already cached in titles:       11089
To embed:                       77
Batches:                        1 of up to 80 titles
Time at 100 titles a minute: about 1 minute(s)
Cost: about 1616 tokens, US$0.0003 at US$0.2 per million
First 15: apac partner enablement - onestream (design & build principal delivery manager) | the salvation army aged care in riverview has been caring from the heart since 1880. bring your caring spirit and join us as a volunteer in pastoral care or leading chapel | the salvation army aged care in chapel hill has been caring from the heart since 1880. bring your caring spirit and join us as a pastoral care volunteer | the salvation army, pacific lodge aged care, in collaroy has been caring from the heart since 1880. bring your caring spirit and join us as a pastoral care volunteer | 🌟 join the salvation army op shop and café’ at golden grove and be part of something extraordinary! 🌟 | senior analyst - r&d | director of oceania | control monitoring & testing (cmat) analyst - 1 year contractor | assistant site manager - kalgoorlie | forward deployed engineer, ai adoption acceleration (apj) | management opportunities - new store opening | package car driver ( ref xra ) | senior analyst, finance, global infrastructure + energy | fragrance & beauty boutique manager | vice president, application remediation governance analyst, global information security, sydney, australia
```

### Local backfill

A local database (`embed_check` in the `as-schema-check` container) built from every migration, with live's rows
copied in read-only. The first real run embedded the titles no job had; the second found nothing to do:

```
Embedded 77/77 of 11166 distinct job titles; gave 0 jobs their title's embedding
Gave 349 matches the title nearest their job's
Jobs still without a title embedding: 0
(second run)
Embedded 0/0 of 11166 distinct job titles; gave 0 jobs their title's embedding
Gave 0 matches the title nearest their job's
Jobs still without a title embedding: 0
```

### Comparison report

Read-only on the local database above, no Gemini calls (every title was embedded by the backfill). Live has only 2
confirmed users, so the 3 test personas whose roles differ from them are added. Existing matches are ignored in both
modes, so each shows everything it would offer; the old method is `match_candidates` topped up by
`related_candidates` (0061), as `scoreMatches` on main does it.

14774 jobs, 11170 distinct titles, all embedded locally. Settings: MATCH_CUTOFF 0.75, MATCH_FLOOR 0.6, 250 places, minimum 100. Existing matches ignored in both modes. 2 confirmed users and 3 personas.

#### 1. Per user

| User | Title | Jobs (picked / share) | Final cut-off | Embedding total | Reached 100 | Old method total | Both |
|:--|:--|--:|--:|--:|:--|--:|--:|
| User 1 (5b982b5a) | registered nurse | 125 / 125 | 0.75 | 137 | yes | 278 | 126 |
|  | graduate nurse | 125 / 125 | 0.75 |  |  |  |  |
| User 2 (b998dffb) | data analyst | 250 / 250 | 0.75 | 250 | yes | 100 | 61 |
| Persona: CS student | software engineer | 125 / 125 | 0.75 | 198 | yes | 257 | 92 |
|  | frontend developer | 125 / 125 | 0.75 |  |  |  |  |
| Persona: Electrician | electrician | 125 / 125 | 0.75 | 173 | yes | 100 | 76 |
|  | leading hand electrician | 125 / 125 | 0.75 |  |  |  |  |
| Persona: Graduate civil engineer | graduate civil engineer | 125 / 125 | 0.75 | 170 | yes | 168 | 54 |
|  | civil engineer | 125 / 125 | 0.75 |  |  |  |  |

#### 2. The 3 users where the methods differ most

##### Persona: Graduate civil engineer: Graduate Civil Engineer, Civil Engineer

Overlap: 54 in both; 116 only embedding (of 170); 114 only the old method (of 168). 0 topped up; lowest similarity used 0.794.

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

Only the old method finds: 114 (the 15 most and 15 least similar shown)

By similarity: 0.80+: 7, 0.75+: 46, 0.70+: 59, 0.65+: 2

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Director – Civil Engineering Lead I Energy | AECOM | 0.811 |
| Senior Pavement Engineer | AECOM | 0.809 |
| Structural Engineer - Hydropower Projects | AFRY | 0.809 |
| Project Engineer - Planning | Fulton Hogan | 0.808 |
| Engineer, Water Resources & Flooding | Colliers | 0.802 |
| Ports & Maritime Civil Lead | AECOM | 0.802 |
| Principal Hydraulic Engineer | Kellogg Brown & Root | 0.801 |
| Senior Water Infrastructure Engineer | AECOM | 0.799 |
| Senior Class 2 Hydraulic Engineer | CSA Recruitment | 0.797 |
| Principal Bridge Designer | Kellogg Brown & Root | 0.796 |
| Principal Highways Engineer | AECOM | 0.793 |
| Associate Director, Transport Infrastructure – Civil Engineering | AECOM | 0.789 |
| Pavements Engineer | Melbourne | AECOM | 0.786 |
| Pavements Engineer | Melbourne | AECOM | 0.786 |
| Pavements Engineer | Melbourne | AECOM | 0.786 |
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

Overlap: 61 in both; 189 only embedding (of 250); 39 only the old method (of 100). 0 topped up; lowest similarity used 0.773.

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

Only the old method finds: 39 (the 15 most and 15 least similar shown)

By similarity: 0.75+: 13, 0.70+: 20, 0.65+: 6

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Data Analyst | Part-time, max-term | Balcatta Support Centre | Sodexo | 0.770 |
| Senior Data Engineer - Trading Desk | TMGM | 0.767 |
| Lead Analyst (Crisis Intelligence) | samdesk Canada | 0.766 |
| Senior Manager Advanced Analytics And Modelling | Commonwealth Bank of Australia | 0.763 |
| Senior Data & AI Governance Specialist | Xero | 0.763 |
| Senior Data & AI Governance Specialist | Xero | 0.763 |
| Senior Data & AI Governance Specialist | Xero | 0.763 |
| Graduate Sales Analyst - Sales Development Program | Accenture | 0.763 |
| Crew Lead - Engineering Data | Commonwealth Bank of Australia | 0.760 |
| Rectifications Analyst | Apex Group | 0.757 |
| Operations Analyst – Energy Trading | Qube Research & Technologies | 0.751 |
| Legal Data Strategy Director | Legora | 0.750 |
| Lead Senior Operations Analyst (Mainframe) | Centorrino Technologies | 0.750 |
| Senior Data Scientist - AI Technical Solutions | Quantium | 0.750 |
| Lv3 Business Improvement & Data Analytics Specialist - AWSPO | Amentum | 0.745 |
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

Overlap: 92 in both; 106 only embedding (of 198); 165 only the old method (of 257). 0 topped up; lowest similarity used 0.764.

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

Only the old method finds: 165 (the 15 most and 15 least similar shown)

By similarity: 0.80+: 39, 0.75+: 83, 0.70+: 39, 0.65+: 4

| Title | Company | Embedding similarity |
|:--|:--|--:|
| Senior Software Engineer - Machine Learning | realestate.com.au | 0.838 |
| Senior Software Engineer (Computer Vision / ML Engineer) | RELX | 0.836 |
| Software Engineer – Defence & Emerging Technologies | DXC Technology | 0.833 |
| Senior Software Engineer - 9 months | Leidos | 0.831 |
| Software Engineer, AI Tooling, Information Security | Airwallex | 0.828 |
| Software Engineer - Machine Learning Frameworks | IMC | 0.826 |
| Staff Software Engineer - Java | Commonwealth Bank of Australia | 0.824 |
| Senior Software Engineer - Integrations | Magentus | 0.824 |
| Mobile Engineer | BJAK | 0.821 |
| Staff Software Engineer - AI Powered Engineering | Commonwealth Bank of Australia | 0.820 |
| Senior Solution Engineer | Snowflake | 0.819 |
| Senior Software Engineer, Business Accounts | Airwallex | 0.819 |
| Staff Software Engineer. NET Full Stack | Commonwealth Bank of Australia | 0.819 |
| Middleware Engineer | Leidos | 0.818 |
| Middleware Engineer | Leidos | 0.818 |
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
| 0.85 to 0.90 | 194 |
| 0.80 to 0.85 | 342 |
| 0.75 to 0.80 | 208 |

Jobs only the old method finds, by their best embedding similarity: 0.85+: 27, 0.80+: 89, 0.75+: 219, 0.70+: 145, 0.65+: 14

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

#### 4. Recommended MATCH_CUTOFF and MATCH_FLOOR

**MATCH_CUTOFF 0.80 and MATCH_FLOOR 0.75** (the code keeps 0.75 and 0.60, as the brief set, until you decide).

- The floor of 0.60 admits most of the database. For every user, 9,000 to 13,000 of the 14,774 jobs sit between 0.60
  and 0.75, and those bands are other occupations: at 0.65 to 0.75 the commonest titles are cleaner, driver, chef,
  storeperson and account manager for the nurse, the data analyst and the electrician alike. Gemini time spent there
  is wasted.
- 0.75 to 0.80 is mixed: nursing assistant, veterinary nurse and occupational therapist for the nurse, service
  technician and maintenance fitter for the electrician (related), but software engineer and customer service
  representative for the data analyst, and project manager for the civil engineer (not). It's a reasonable floor for
  titles with few jobs, not a place to start.
- 0.80 and up is consistently on target (senior data analyst, business analyst, data engineer, BI analyst for the data
  analyst; structural engineer, civil designer for the civil engineer).
- With 0.80/0.75 every title in this run would still fill most of its share: every title already took its full share
  at 0.75 here (the lowest similarity used was 0.764 to 0.812), and the data analyst has 146 jobs at 0.80 or more.

Other findings worth deciding on, which no cut-off fixes:

- The 250 places, not the cut-off, are what bind: no title stepped below 0.75. Over several nights, later runs reach
  the jobs one run leaves out, since selection skips jobs already matched.
- Splitting places evenly before merging wastes them when titles overlap: the nurse's two titles found mostly the same
  jobs, so the merge kept 137 of 250, and the top-up only tops up to 100. Refilling to 250 from the next nearest after
  the merge would use them.
- Title embeddings weigh modifiers heavily: "graduate nurse" reaches Graduate Engineer (0.828) and Graduate Accountant
  (0.812) before Enrolled Nurse (about 0.73), and a bare "Engineer" (0.88) reaches both software and civil engineers.
  This is the main source of off-target jobs in embedding mode; it needs either the job's description in the
  embedding or the standard-title families as a second signal, not a different threshold.
- What only the old method finds sits mostly at 0.70 to 0.80 (364 of 494 jobs across users): longer titles such as
  "Senior Software Engineer - Machine Learning" (0.838) or "Pavements Engineer" (0.786) that the cap crowded out, and
  a tail of genuinely related jobs below 0.75 ("Enrolled Nurse" 0.70 to 0.73, "RN Level 1" 0.73).
