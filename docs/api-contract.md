# API contract (frontend <-> server)

Agreed before the backend and frontend streams build against it. Either side changes a shape only by changing this
file first, in its own commit on main. All paths are under `/api/v1`. Bodies are JSON; keys are camelCase except the
profile's, which keep the stored snake_case. An error is `{ "error": "<sentence for the user>" }` with a 4xx status.

## Auth

Sign-in is Supabase OAuth only: `signInWithOAuth({ provider: "google" })` and `signInWithOAuth({ provider: "azure" })`.
Every signed-in request sends `Authorization: Bearer <supabase access token>`. A missing or bad token is 401.

## The job card (one shape for every list)

```ts
interface Job {
  jobId: string;
  title: string;            // tidied at ingest: no shouting, stars or calls to action
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null;  // what the card shows: "Sydney NSW", "Sydney NSW +3", "Queensland", "Remote (Australia)"; null shows nothing
  pay: string | null;       // "$78k–$85k", "$95k", "Up to $120k", "From $90k", "$40/hr", "$32.50–$40/hr", "$650/day"; null when the ad doesn't say
  logoUrl: string | null;   // absolute URL of a 96x96 WebP on white, immutable (cached a year); null: show the company's initial
  applyUrl: string | null;
  workMode: "on_site" | "hybrid" | "remote" | null;
  employmentType: "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual" | null;
  postedAt: string | null;  // ISO time
  isFresh: boolean;         // one of the 20 open jobs posted most recently
  listing: boolean;         // Apply opens the role's listing on a job site, not the employer's own page
}
```

Labels (frontend `lib/jobText.ts`): internship "Internship", graduate "Graduate program", full_time "Full-time",
part_time "Part-time", contract "Fixed-term", casual "Casual"; on_site "On-site", hybrid "Hybrid", remote "Remote".
Logos load lazily (`loading="lazy"`, width and height 96 set so nothing shifts).

## Public (no token)

- `GET /jobs?limit=&cursor=&q=` -> `{ jobs: Job[], nextCursor: string | null, total: number }`. The visitor feed,
  newest first. `limit` 1-100, default 30. `q` is the keyword filter (title and company words, every word must
  match). The first page with no `q` and no `cursor` is prebuilt and cached by the server (it sends
  `Cache-Control: public, max-age=60, stale-while-revalidate=600`); the frontend asks for `limit=30` first.
- `GET /stats` -> `{ jobs: number, employers: number }`.

## Matches (token)

```ts
interface Match extends Job {
  matchScore: number | null;   // 0-100; null for a More roles job the user applied to before it was scored (no ring)
  matchedTitle: string | null; // the wanted role it matched, as the user wrote it; an intern title for a student's intern match
  appliedAt: string | null;
}
interface MatchCounts { yours: number; more: number; applied: number }
```

- `GET /matches?view=yours|applied&limit=&cursor=&q=` -> `{ matches: Match[], nextCursor, counts: MatchCounts }`.
  `yours`: every job scored 30+, topped up to 250 with the next best, highest score first. `applied`: newest applied
  first. (`view=open` stays accepted as `yours`'s old name.)
- `GET /matches/others?limit=&cursor=&q=` -> `{ jobs: Job[], nextCursor }`. More roles: every other open job, newest
  first, unscored (no score ring).
- `POST /matches/:jobId/applied` / `DELETE /matches/:jobId/applied` -> `{ jobId, appliedAt: string | null }`. Any
  open job can be applied to: a More roles job gets a match with no score (the next scoring run scores it), and moving
  it back removes that match, so it returns to More roles. 404 when the job doesn't exist. The UI calls it "Applied" (never "Clicked").

There are no blockers on a match: the field is gone.

## Resume (token)

- `POST /resume` multipart `file` (PDF or DOCX, at most 10 MB) -> `{ resumeId, status: "parsing" | "ready" }`, or 400
  with a sentence: not a resume, too large, wrong type, or "You've uploaded 5 resumes today. Upload this one again
  tomorrow." The file is deleted once parsed; only its name is kept.
- `GET /resume` -> `{ resumeId, status: "parsing" | "ready" | "failed", parseError?: string, profile?: ResumeProfile,
  fileName: string | null }`; 404 before any upload. The frontend polls it while `parsing`.

```ts
type Level = "entry" | "mid" | "senior";
interface Education { qualification: string; institution: string | null; graduation_year: number | null; completed: boolean }
interface Role { title: string; company: string | null; start: string | null; end: string | null; highlights: string[] } // start/end "YYYY-MM" or "YYYY"; end null = current
interface Project { name: string; description: string; tools: string[] }
interface ResumeProfile {
  summary: string; level: Level; years_experience: number | null;
  suggested_roles: string[];   // 3-5 distinct titles; a student's intern titles first
  skills: string[];            // licences are skills too ("Driver's licence", "AHPRA registration")
  experience: Role[]; education: Education[]; projects: Project[];
}
```

Dates show as "Jul 2026 – Present" ("Jul 2026" from "2026-07", "2026" from "2026", "Present" for a null end).
Education shows its parts: qualification, institution, and "Expected 2027" when not completed, else the year.

## Profile (token)

- `GET /profile` -> `{ profile: ConfirmedProfile | null, matches: number, scoring: boolean, shortlist: number }`.
- `POST /profile/confirm` body `ConfirmedProfile` -> `{ ok: true, unmappedRoles: string[], errors: string[] }`. Saving
  rescores the user when their roles, level, education, experience or projects changed.

```ts
interface ConfirmedProfile {
  wanted_roles: string[];   // 1-5
  level: Level;
  education?: Education[]; experience?: Role[]; projects?: Project[];
}
```

## Gone

`DELETE /account` (the delete-account feature), `GET /health` and `GET /api/v1/health` are removed, along with Sentry
and every monitoring hook on both sides.
