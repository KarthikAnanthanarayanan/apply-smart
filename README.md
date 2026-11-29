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
