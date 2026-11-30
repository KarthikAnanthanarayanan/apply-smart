<img alt="architecture" src="architecture/architecture.svg" />

## API

`npm run api` (in `server/`) starts the HTTP API on `API_PORT` (default 3001). It is its own process: it starts
pg-boss to queue work but runs no workers, so run `npm run worker` alongside it.

Every request needs the user's Supabase access token as `Authorization: Bearer <token>`. The user is always the
one the token belongs to; a user ID in the request is ignored. Errors are JSON: `{ "error": "<message>" }`.

### `GET /resume`

The signed-in user's latest upload.

| Status | Body |
| --- | --- |
| 200 | `{ "id": "<resume id>", "parse_status": "parsing" \| "ready" \| "failed", "parse_error"?: string, "gemini_profile"?: object }`. `parse_error` is present only when `failed`, `gemini_profile` only when `ready`. |
| 401 | Missing or invalid token. |
| 404 | The user has no resume. |

### `POST /profile/confirm`

Saves the profile the user confirmed and queues their first scoring run.

Body: `{ "wanted_roles": string[] (1 to 5), "city": string | null, "state": "New South Wales" | "NSW" | …, "level": "entry" | "junior" | "mid" | "senior" | "lead" | "executive" }`

| Status | Body |
| --- | --- |
| 200 | `{ "ok": true, "unmappedRoles": string[], "errors": string[] }`. `unmappedRoles` are roles no standard title was found for; `errors` are non-fatal problems (for example a Gemini call that failed). |
| 400 | `{ "error": "<validation message>" }` when the body isn't JSON or fails validation. |
| 401 | Missing or invalid token. |

## Embeddings and search

Embeddings come from `gemini-embedding-2` at 768 dimensions (stored in pgvector `vector(768)` columns with HNSW
cosine indexes, migration 0013). Every call goes through the same Gemini client and concurrency gate as the rest.

| What | Text embedded | When |
| --- | --- | --- |
| `standard_titles.embedding` | the ESCO occupation name with its ESCO synonyms | nightly tagging (only ones missing), or `npm run embed:backfill` |
| `title_embeddings` | each distinct normalised job title, once ever | nightly tagging, for titles not yet in `title_synonyms` |
| `jobs.embedding` | title plus the first 1,000 characters of the description | ingestion, for new jobs |
| `resumes.embedding` | the parsed profile (roles, level, summary, skills, past titles) | when the resume is parsed (scoring embeds any that missed it) |

`npm run embed:backfill [standard-titles|jobs|resumes]` (in `server/`) embeds whatever is missing. Embedding is
limited by Gemini's quota: a run that hits the daily quota stops cleanly and the next run carries on. On the free tier
that is 100 texts a minute and 1,000 a day per model (resetting at midnight Pacific), so the first backfill of about
3,000 standard titles and 5,500 jobs takes several days; on a paid tier set `GEMINI_EMBED_TEXTS_PER_MINUTE` to its
limit and it takes minutes. Until every standard title is embedded, tagging skips the similarity step.

### Title tagging

1. A title already in `title_synonyms` is linked for free.
2. Otherwise its embedding is compared with every standard title's. It is linked straight away when the closest is at
   least `minSimilarity` similar and at least `minMargin` ahead of the runner-up (`SIMILARITY_THRESHOLDS` in
   `server/src/worker/titles/similarity.ts`), along with any other standard titles above `minSimilarity`, ranked by
   similarity. Titles Gemini has already found no match for skip this step.
3. Uncertain titles go to Gemini as before.

The thresholds start at 0.80 similarity and a 0.03 margin. To tune them, run `npm run titles:tune` once every standard
title is embedded. It samples titles Gemini has already answered, plus titles it found no match for, and prints, for a
grid of thresholds, how many titles similarity would link, how often its pick agrees with Gemini's, how many no-match
titles it would wrongly link, and the share left for Gemini.
4. Either way the result is saved to `title_synonyms` (`source` = `similarity` or `gemini`), so the title is free from
   then on.

### Candidate selection

Scoring shortlists the title matches (as before) plus the 100 unscored jobs closest to the user's resume embedding, in
any state. Each job appears once. Title matches and close resume matches come first; within each group, jobs in the
user's state, then remote, then elsewhere. The first 50 are scored by Gemini.

### Gemini Batch API

Nightly tagging (the uncertain titles) and nightly scoring go through the Gemini Batch API, at half the price of live
requests. The job is submitted, then polled every 30 seconds for up to an hour. Its answers get the same validation as
live answers. If the batch can't be created, fails, or isn't done within the hour, it is cancelled and the work runs on
the live API, so the night still finishes. A single failed request inside a successful batch is retried live on its own
(tagging) or that user is queued for a live scoring run (scoring). The chain order is unchanged: tagging, then cleanse,
then scoring. Resume parsing, a user's first scoring, and role mapping always use the live API.

### Hybrid search

`search_matches(p_user_id, p_query, p_query_embedding, p_limit, p_min_similarity)` (migration 0014) searches one user's
`job_matches`. It combines full-text search (`jobs.search`, a generated tsvector over title, company and description)
with similarity to the query's embedding, fusing the two rankings, and returns each job with its match score. Signed-in
callers can only search their own matches. `searchMatches(userId, query)` in `server/src/search/searchMatches.ts` embeds
the query and calls it.
