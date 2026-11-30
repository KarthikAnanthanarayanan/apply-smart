<img alt="architecture" src="architecture/architecture.svg" />

## API

`npm run api` (in `server/`) starts the HTTP API on `API_PORT` (default 3001). It is its own process: it starts
pg-boss to queue work but runs no workers, so run `npm run worker` alongside it.

Every endpoint is under `/api/v1`, one route file per resource in `server/src/api/routes/` (resume, profile, matches,
account), all mounted in `server/src/api/app.ts`. Every request needs the user's Supabase access token as
`Authorization: Bearer <token>`; without a valid one the answer is 401 `{ "error": "Sign in to continue." }`. The user
is always the one the token belongs to; a user ID in the request is ignored. Errors are JSON: `{ "error": "<message>" }`,
and an unexpected failure is a 500 that never includes the underlying error. Response fields are camelCase.

| Endpoint | What it does |
| --- | --- |
| `POST /api/v1/details` | Upload a resume |
| `GET /api/v1/resume` | The latest upload's parsing status and profile |
| `POST /api/v1/profile/confirm` | Save the confirmed profile and start scoring |
| `GET /api/v1/matches` | The user's matches with their jobs, a page at a time |
| `DELETE /api/v1/account` | Delete the user and everything about them |

### `POST /api/v1/details`

Uploads the user's resume as `multipart/form-data`, the file in the `file` field. The file must be a PDF or Word
(.docx) file of at most 10 MB, judged by its contents, not its name. It is parsed in the background: poll
`GET /api/v1/resume` until `status` is `ready` (or `failed`).

| Status | Body |
| --- | --- |
| 200 | `{ "resumeId": "<resume id>", "status": "parsing" \| "ready" }`. `ready` when this exact file was already parsed. |
| 400 | `{ "error": "<message>" }` for a missing, empty, unsupported or oversized file. |
| 401 | Missing or invalid token. |

### `GET /api/v1/resume`

The signed-in user's latest upload.

| Status | Body |
| --- | --- |
| 200 | `{ "resumeId": "<resume id>", "status": "parsing" \| "ready" \| "failed", "parseError"?: string, "profile"?: object }`. `parseError` is present only when `failed`, `profile` (Gemini's reading of the resume) only when `ready`. |
| 401 | Missing or invalid token. |
| 404 | The user has no resume. |

### `POST /api/v1/profile/confirm`

Saves the profile the user confirmed and queues their first scoring run.

Body: `{ "wanted_roles": string[] (1 to 5), "city": string | null, "state": "New South Wales" | "NSW" | …, "level": "entry" | "junior" | "mid" | "senior" | "lead" | "executive" }`

| Status | Body |
| --- | --- |
| 200 | `{ "ok": true, "unmappedRoles": string[], "errors": string[] }`. `unmappedRoles` are roles no standard title was found for; `errors` holds one general message when some roles couldn't be looked up just now (the details are only logged). |
| 400 | `{ "error": "<validation message>" }` when the body isn't JSON or fails validation. |
| 401 | Missing or invalid token. |

### `GET /api/v1/matches`

The user's matches joined with their jobs, best `matchScore` first, then the most recently scored (`list_matches`,
migration 0017).

Query: `status` (optional: `new` for matches with no status yet, `saved`, `applied` or `dismissed`), `limit` (1 to 100,
default 50), `cursor` (the `nextCursor` of the page before).

| Status | Body |
| --- | --- |
| 200 | `{ "matches": Match[], "nextCursor": string \| null }`. `nextCursor` is null on the last page. |
| 400 | `{ "error": "<validation message>" }` for an invalid `status`, `limit` or `cursor`. |
| 401 | Missing or invalid token. |

`Match`: `{ "jobId", "title", "company", "city", "state", "remote", "applyUrl", "lastUpdated", "matchScore" (0 to 100),
"reasons": string[], "checks": string[], "status": "saved" | "applied" | "dismissed" | null, "scoredAt" }`. `reasons`
are why the job fits; `checks` are what the user should check before applying.

### `DELETE /api/v1/account`

Deletes everything about the user: their resume files in Storage first (so a failure never leaves files without their
rows), then any queued parsing or scoring jobs, their matches, resumes and profile, and finally their Supabase auth
user. Calling it again after a failure finishes the deletion.

| Status | Body |
| --- | --- |
| 204 | Empty. |
| 401 | Missing or invalid token. |
| 500 | Something couldn't be deleted; call it again. |

## Embeddings and search

Embeddings come from `gemini-embedding-2` at 768 dimensions (stored in pgvector `vector(768)` columns with HNSW
cosine indexes, migration 0013). Every call goes through the same Gemini client and concurrency gate as the rest.

| What | Text embedded | When |
| --- | --- | --- |
| `standard_titles.embedding` | the ESCO occupation name with its ESCO synonyms (`standard_titles.esco_synonyms`) | the nightly `embed-missing` step |
| `title_embeddings` | each distinct normalised job title, once ever | nightly tagging, for titles not yet in `title_synonyms` |
| `jobs.embedding` | title plus the first 1,000 characters of the description | the nightly `embed-missing` step, newest first |
| `resumes.embedding` | the parsed profile (roles, level, summary, skills, past titles) | when the resume is parsed (scoring embeds any that missed it) |

Each night, after cleansing and before scoring, the `embed-missing` step embeds whatever has no embedding yet: every
standard title first, then jobs, newest first, until Gemini's daily embedding quota runs out. A backfill therefore
finishes on its own over as many nights as it needs. On the free tier the quota is 100 texts a minute and 1,000 a day
per model (resetting at midnight Pacific), so the first backfill of about 3,000 standard titles and 5,500 jobs takes
several nights; on a paid tier set `GEMINI_EMBED_TEXTS_PER_MINUTE` to its limit and it takes one. Until every standard
title is embedded, tagging skips the similarity step. Because tagging runs before `embed-missing`, similarity first
links titles the night after the last standard title is embedded, which leaves a day to run `npm run titles:tune`.

### Daily Gemini quota

A 429 from Gemini whose `quotaId` contains `PerDay` means that day's quota is used up. The client doesn't retry it: it
throws `GeminiDailyQuotaError`, logs it once, and fails every later call for the same kind of work (generation or
embeddings, which have separate quotas) straight away until midnight Pacific. Tagging, scoring and embedding stop that
work quietly and the nightly chain carries on; what was skipped is picked up on a later night. A resume parsed while the
generation quota is used up is marked failed, asking the user to upload it again. Per-minute 429s are retried with
backoff as before.

### Title tagging

1. A title already in `title_synonyms` is linked for free.
2. Otherwise its embedding is compared with every standard title's. It is linked straight away when the closest is at
   least `minSimilarity` similar and at least `minMargin` ahead of the runner-up (`SIMILARITY_THRESHOLDS` in
   `server/src/worker/titles/similarity.ts`), along with any other standard titles above `minSimilarity`, ranked by
   similarity. Titles Gemini has already found no match for skip this step.
3. Uncertain titles go to Gemini as before.

The thresholds start at 0.80 similarity and a 0.03 margin. To tune them, run `npm run titles:tune` once every standard
title is embedded, and before the next nightly tagging: once similarity has linked a title, `title_synonyms` no longer
holds only Gemini's answers and the script refuses to run. It samples titles Gemini has already answered (leaving out
ESCO's own labels, which never reach similarity), plus titles it found no match for in proportion, and prints, for a
grid of thresholds, how many titles similarity would link, how often its pick agrees with Gemini's, how many no-match
titles it would wrongly link, and the thresholds that link the most titles while agreeing at least 97% of the time.
4. Either way the result is saved to `title_synonyms`, so the title is free from then on.

### Candidate selection

Scoring shortlists the title matches (as before) plus the 100 unscored jobs closest to the user's resume embedding, in
any state. Each job appears once. Title matches and close resume matches come first; within each group, jobs in the
user's state, then remote, then elsewhere. The first 50 are scored by Gemini.

### Hybrid search

`search_matches(p_user_id, p_query, p_query_embedding, p_limit, p_min_similarity)` (migration 0014) searches one user's
`job_matches`. It combines full-text search (`jobs.search`, a generated tsvector over title, company and description)
with similarity to the query's embedding, fusing the two rankings, and returns each job with its match score. Signed-in
callers can only search their own matches. `searchMatches(userId, query)` in `server/src/search/searchMatches.ts` embeds
the query and calls it.
