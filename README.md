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
