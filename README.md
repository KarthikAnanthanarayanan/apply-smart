<img width="4260" height="1716" alt="architecture" src="https://github.com/user-attachments/assets/248adb3e-79c1-475e-8645-98202f5d6111" />

# Apply Smart

Apply Smart collects Australian job postings straight from companies' own job boards, links each job to a standard
occupation, and keeps the list fresh every night.

## How it works

- **Companies** are discovered from Common Crawl's URL index, one row per company job board. Only boards with at
  least one Australian job are saved.
- **Ingestion** runs nightly at 2am (Sydney time) on a [pg-boss](https://github.com/timgit/pg-boss) queue per job
  board, one company at a time and one request a second per board. Each company's jobs are fetched, filtered and
  saved, and jobs that are closed or no longer qualify are removed.
- **Title tagging** runs at 4am: job titles without a known synonym are classified by Gemini into
  [ESCO](https://esco.ec.europa.eu/) occupations, and the answers are stored as synonyms so each title is asked
  about once.

### Matching users to jobs

- **Upload** (`uploadResume`): PDF or .docx, up to 10 MB; anything else gets "Please upload a PDF or Word (.docx)
  file." The file is hashed, and uploading the current resume again returns its saved profile. Otherwise it is
  stored in the private `resumes` bucket, its text is extracted with pdf-parse or mammoth, and Gemini reads it into a
  Zod-validated profile saved to `resumes.gemini_profile`. Each user keeps one resume: the previous one is deleted
  only once the new one is parsed and saved.
- **Confirm** (`confirmProfile`): the user's confirmed roles, city, state and level are saved to `profiles` (a state
  code or name in any case is stored as the full name). Each role is linked to standard titles through
  `title_synonyms`, with Gemini classifying roles it doesn't know yet, and one scoring run is queued for the user.
  When the roles, state or level change, matches the user hasn't saved, applied to or dismissed are deleted.
- **Scoring** runs on the `score-matches` queue, for one user when they confirm and for every user after the 4am
  title tagging. Up to 50 jobs in the user's state or remote and not scored for them yet are picked through their
  roles' closest standard titles (synonym rank 1), widening a rank at a time up to 5 only while fewer than 50 are
  found; the closest rank comes first, then the user's state, then remote, then newest. They are sent to Gemini in one request with the resume profile and trimmed descriptions. Each job gets a
  score from 0 to 100, what lines up and what to check, saved to `job_matches`, which Realtime pushes to the feed.
  A score that fails validation is dropped on its own, and its job is scored on the next run.

### Job boards

Greenhouse, Lever, Ashby, Workday, Workable, Teamtailor and BambooHR. Each has a fetcher in
`backend/src/services/ats/` that returns the same job shape and never throws.

### Which jobs are kept

- **In Australia.** Locations are parsed from the board's structured address and free text: look-alikes such as
  "Melbourne, FL", "Perth, Scotland" or "Bellevue, WA" are rejected, multi-location jobs are kept when one of their
  locations is Australian, and ambiguous text ("Remote", "APAC") is rejected.
- **Recent.** Jobs whose board date (last updated, else posted) is more than 20 days old are dropped. A board that
  gives no date (BambooHR) is dated from when the job was first saved.
- **Once.** Re-posts of the same job are collapsed: the same title at the same place within a company, or the same
  Greenhouse job or Workday requisition posted on several of an organisation's boards.

## Setup

Requires Node.js 24 and a Supabase (Postgres) project.

```sh
cd backend
npm install
cp .env.example .env   # fill in Supabase, Postgres and Gemini settings
```

Apply the SQL files in `db/migrations/` in order.

## Scripts

Run from `backend/`:

| Command | What it does |
| --- | --- |
| `npm run worker` | Starts the queue worker and the nightly schedules |
| `npm run backfill:jobs` | Queues a full ingestion now, instead of waiting for 2am |
| `npm run seed:companies` | Finds job boards in Common Crawl, verifies them and saves those with Australian jobs (`--dry-run <file>` to verify without saving, `--save <file>` to save a dry run) |
| `npm run esco:titles` | Loads the ESCO occupations into `standard_titles` |
| `npm test` | Runs the unit tests |
| `npm run typecheck` | Type-checks the backend |
