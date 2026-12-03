# Apply Smart frontend

React, Vite and TypeScript. It reproduces `design/prototype.dc.html` (layout, tokens, fonts, spacing, radii, copy, icons,
animations and states) and runs it against the real API and Supabase Auth. `JOURNEY.md` lists every step of the journey
and whether it is built.

## Run it

1. Start the API and the worker from `server/` (`npm run api`, `npm run worker`). The API listens on port 3001.
2. Copy `.env.example` to `.env` and fill it in:
   - `VITE_SUPABASE_URL`: the project URL.
   - `VITE_SUPABASE_ANON_KEY`: the publishable (or anon) key. It is safe in a browser.
   - `VITE_API_URL` (optional): the API's origin when it isn't served from the same origin. Leave it empty in
     development; Vite proxies `/api` to `http://localhost:3001`, or to `API_PROXY_TARGET` if that is set. When it is
     set, add this site's origin to the server's `CORS_ORIGINS`.
   - `VITE_SITE_URL` (optional): the public origin, for the canonical link, the link preview image and `sitemap.xml`,
     which the build writes next to `robots.txt`.
   - `VITE_SENTRY_DSN` and `VITE_SENTRY_ENVIRONMENT` (optional): send browser errors to Sentry. Without a DSN the
     Sentry SDK is never loaded.
3. `npm install`, then `npm run dev` and open http://localhost:5173.

The service role key never goes in this folder's `.env` or in the bundle. Only the Playwright test reads it, from
`server/.env`, in Node, to create and delete its throwaway user.

## Sign in

Email one-time codes and Google, through Supabase Auth with PKCE. The "Continue with Google" button appears only when
the Supabase project has the Google provider turned on (it reads `/auth/v1/settings`). To turn it on, create an OAuth
client in Google Cloud, add its ID and secret under Authentication → Providers → Google in Supabase, and add the
site's URL to the allowed redirect URLs.

Supabase Auth settings the app relies on (Supabase dashboard → Authentication):

- URL Configuration: Site URL is the production origin, and Redirect URLs list it and `http://localhost:5173`. Sign-in
  links and Google send people back to `window.location.origin`, so any other origin is refused.
- Email: the app asks for the 6-digit code, so the Magic Link template must show `{{ .Token }}` (it can keep the link
  too), and Email OTP length stays at 6.
- Supabase's built-in email service sends only a few emails an hour per project, and the app explains that limit when
  it is hit. For real users, set up custom SMTP under Authentication → Emails → SMTP Settings (any provider, such as
  Resend, with a verified sending domain), then raise the email rate limit under Rate Limits.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server on port 5173 |
| `npm run build` | Typecheck, then a production build in `dist/` |
| `npm run preview` | Serve the build on port 4173, with the same `/api` proxy |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit and component tests (Vitest, jsdom, Testing Library) |
| `npm run e2e` | The whole journey in Playwright at 1440, 768 and 375 px wide |

`npm run e2e` needs the API, the worker and `server/.env`. For each width it creates a confirmed throwaway user with
the admin API and answers the "send code" request itself, so no email is sent. It then signs in with a real one-time
code from the admin API, uploads a PDF made from the electrician persona, confirms the profile, waits for scored
matches, applies to one (with undo and the Applied tab), edits and saves the profile, checks the applied role kept,
and deletes the account through the app. The user is deleted again afterwards
in case the test stopped early.

## Layout

Tests sit next to what they test.

- `src/App.tsx`: the journey's state: session, view, upload, sign-in, confirm and save. It composes the pages, bars
  and dialogs.
- `src/pages/`: one per screen. `FeedPage` lists jobs or matches, and `ProfilePage` shows a signed-in profile.
- `src/features/`: each feature's components, hooks and logic together.
  - `auth/`: sign-in dialog, Supabase sign-in calls, session hook.
  - `search/`: search box, empty state, the search hook and its wording.
  - `feed/`: job card and its parts, live scoring, paging and infinite scroll.
  - `applied/`: the "Your matches" and "Applied" tabs, moving a match between them with undo, and the applied line.
  - `upload/`: choose and reading dialogs, file checks, drag and drop, upload and polling.
  - `profile/`: the profile cards and fields, review and unsaved bars, and the draft logic.
- `src/components/`: shared UI: header, "How it works" drawer, hero and its scroll effects, modal shell, floating bar,
  toast, back to top, notice, and `icons/` (one per file).
- `src/api/`: one typed client per backend area (`jobs`, `matches`, `profile`, `resume`, `account`) over `client.ts`.
- `src/lib/`: config, the Supabase client, storage, motion, formatting, optional Sentry, and small shared hooks.
- `src/site/`: what the build writes from `VITE_SITE_URL`: `robots.txt`, `sitemap.xml` and the absolute link tags.
- `src/styles/`: `tokens.css` (colours, radii, shadows, timing) and `global.css` (the prototype's CSS).

## Left out or changed, and why

| What | Why |
| --- | --- |
| Starting without a resume ("basics" path) | The backend scores only users with a parsed resume, so the flow always starts with one. |
| Editing experience, projects and education | No endpoint stores edits to them. They are shown read-only as read from the resume. |
| Hybrid and on-site filters | Jobs only record whether they are remote. |
| Company logos | No logo data. The card shows the company’s initial in the logo’s place. |
| A total on the live scoring bar | How many jobs will be scored isn't known up front, so the bar shows the count so far and fills towards it. |
| "Your matches are ready" dialog and the nudge card | Defined in the prototype but never shown in its journey. |
| "Posted …" dates on cards | The prototype computes them but doesn't render them. |
| Resume file name on another device | The API doesn't store the file name, so it is shown only in the browser that uploaded it. |
| Six levels instead of four | The backend has six (entry, junior, mid, senior, lead, executive). |
| State and city fields on the profile | Confirming a profile needs a state. |
| Sign-in dialog, Sign out button | The prototype has no accounts. |
| Docked search wraps under the logo below 560 px | In the prototype it overflows the screen at phone widths. |
| A `main` landmark and a visually hidden jobs heading | So screen readers get one main region and headings in order. |
