# Apply Smart

Apply Smart collects Australian job postings straight from companies' own job boards, links each job to a standard
occupation, scores jobs against each user's resume, and keeps the list fresh every night.

## How it works

Everything runs on [pg-boss](https://github.com/timgit/pg-boss) queues in one worker (Sydney time).

- **Discovery** runs every Saturday at 10am: new company job boards are found in Common Crawl's URL index, and only
  boards with at least one Australian job are saved.
- **The nightly chain** starts at 2am, and each step queues the next:
  1. **Ingestion**: one queue per job board, one company at a time. Each company's jobs are fetched, filtered and
     saved, and jobs that are closed or no longer qualify are removed.
  2. **Title tagging**: job titles without a known synonym are classified by Gemini into
     [ESCO](https://esco.ec.europa.eu/) occupations, and the answers are stored as synonyms so each title is asked
     about once.
  3. **Cleansing**: companies with no Australian job for 30 days, or whose fetch failed 7 nights in a row, are
     deleted, and a health report is logged.
  4. **Scoring**: new jobs are scored for every user.

### Matching users to jobs

- **Upload** (`uploadResume`): PDF or .docx, up to 10 MB. The text is extracted and Gemini reads it into a profile
  saved to `resumes.gemini_profile`. Each user keeps one resume.
- **Confirm** (`confirmProfile`): the user's confirmed roles, city, state and level are saved to `profiles`, each
  role is linked to standard titles through `title_synonyms`, and one scoring run is queued for the user.
- **Scoring** (`score-matches`): up to 50 jobs in the user's state or remote, not yet scored for them, are picked
  through their roles' closest standard titles and sent to Gemini with the resume profile. Each job gets a score from
  0 to 100 with what lines up and what to check, saved to `job_matches`.

### Job boards

Greenhouse, Lever, Ashby, Workday, Workable, Teamtailor and BambooHR. Each has a fetcher in
`backend/src/services/ats/` that returns the same job shape and never throws.

### Which jobs are kept

- **In Australia.** Look-alikes such as "Melbourne, FL" or "Perth, Scotland" are rejected, multi-location jobs are
  kept when one of their locations is Australian, and ambiguous text ("Remote", "APAC") is rejected.
- **Recent.** Jobs more than 20 days old are dropped. A board that gives no date (BambooHR) is dated from when the
  job was first saved.
- **Once.** Re-posts of the same job within a company, or across an organisation's boards, are collapsed.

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
| `npm run worker` | Starts the queue worker and the schedules |
| `npm run pipeline:run` | Queues the nightly chain now, instead of waiting for 2am |
| `npm run discover:run` | Queues company discovery now, instead of waiting for Saturday |
| `npm run esco:titles` | Loads the ESCO occupations into `standard_titles` |
| `npm test` | Runs the unit tests |
| `npm run typecheck` | Type-checks the backend |
