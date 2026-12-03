# Apply Smart frontend

React, Vite and TypeScript. It reproduces `docs/design/apply-smart-prototype.html` (layout, tokens, fonts, spacing,
radii, copy, icons, animations and states) and runs it against the real API and Supabase Auth. `JOURNEY.md` lists every
step of the journey and whether it is built.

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
| `npm run e2e` | Every Playwright test: the real journey at 1440, 768 and 375 px wide, and the click-through |
| `npm run e2e:clickthrough` | Every control and page change against a mocked API, and the layout at 360, 768 and 1280 px |

`npm run e2e:clickthrough` needs only the dev server: `e2e/mockApi.ts` stands in for the API and Supabase Auth.

The journey (`e2e/journey.spec.ts`) needs the API, the worker and `server/.env`. For each width it creates a confirmed throwaway user with
the admin API and answers the "send code" request itself, so no email is sent. It then signs in with a real one-time
code from the admin API, uploads a PDF made from the electrician persona, confirms the profile, waits for scored
matches, clicks Apply on one (with undo and the Clicked tab), edits and saves the profile, and deletes the account
through the app. The user is deleted again afterwards
in case the test stopped early.

## Layout

Tests sit next to what they test.

- `src/App.tsx`: the journey's state: session, page, upload, sign-in, confirm and save. It composes the pages, bars
  and dialogs.
- `src/pages/`: one per page: `JobsPage`, `HowPage`, `AddProfilePage`, `ProfilePage` and `PrivacyPage`.
- `src/features/`: each feature's components, hooks and logic together.
  - `auth/`: sign-in dialog, Supabase sign-in calls, session hook.
  - `jobs/`: job card, score ring, tabs, the lists and paging, Clicked with undo, live scoring, card motion.
  - `upload/`: the parsing dialog, file checks, upload and polling.
  - `profile/`: the profile fields and the draft logic.
- `src/components/`: shared UI: header, hero and its art, modal, floating bar, toast, busy button, footer and icons.
- `src/api/`: one typed client per backend area (`jobs`, `matches`, `profile`, `resume`, `account`) over `client.ts`.
- `src/lib/`: config, the Supabase client, hash routing with page transitions, storage (and a visitor's Clicked list),
  motion, formatting, optional Sentry.
- `src/site/`: what the build writes from `VITE_SITE_URL`: `robots.txt`, `sitemap.xml` and the absolute link tags.
- `src/styles/app.css`: the prototype's CSS, with a few additions marked at the end.

## Left out or changed, and why

| What | Why |
| --- | --- |
| Company logos | No logo data. The card shows the company’s initial in the logo’s place. |
| Four levels on the page, six in the backend | The backend has entry, junior, mid, senior, lead and executive; a saved junior shows as Entry and an executive as Lead. |
| Resume file name on another device | The API doesn't store the file name, so it is shown only in the browser that uploaded it. |
| Sign-in dialog and a Sign out link | The prototype has no accounts. |
| Tab counts | The prototype styles them but doesn't show them. |
