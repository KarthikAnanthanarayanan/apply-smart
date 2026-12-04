# Port checklist: prototype → app

The source of truth is [apply-smart-prototype.html](apply-smart-prototype.html). Each line is a difference found by opening the prototype and the app side by side (Playwright, 390, 768 and 1280px, every page and state) and by reading both codebases. The prototype wins, except for real data, sign-in and the API. A ticked item is done and was checked in the app; deliberate differences are listed at the end with their reasons.

## Tokens and foundations

- [x] Tokens copied exactly into `frontend/src/styles/tokens.css`: ink, slate, mute, surface, bg `#F7FAFE`, brand `#1A66DB`, navy, amber, danger, good, the `color-mix` lines (line, line-strong, tint, tint-2, wash, brand-press).
- [x] Chip hues: type sky `#E9F1FE/#1B4F9C`, mode lilac `#F1EDFD/#5A3EA8`, date sand `#FBF2E4/#7F450A`, fresh mint `#E5F6EC/#17663A`, dealbreaker red `#FDECEA/#A52A1F` (the app had teal mode and slate date chips).
- [x] Glows (sky, lilac, peach), focus ring, radii (8, 12, 16, sheet `clamp(20px,3vw,28px)`), shadow-2, `--col:760px`, `--sheet:1040px`, gutter, `--gap-top:12px`, `--gap-art:16px`.
- [x] Easings (`--ease`, `--ease-io`, `--ease-exit`, `--spring`) and durations (`--t-press:90ms`, `--t-comp:220ms`).
- [x] Type: Figtree display, Inter body, body 15px/1.5; title `clamp(28px, 1.2rem + 3vw, 44px)`; small title `clamp(24px, 1rem + 2.2vw, 34px)`.
- [x] Page background is the barely-blue `--bg` with the drifting sky, lilac and peach glow behind the art (the app's page was white under a grey band).
- [x] Content sits on one white sheet (`#view`), max 1040px, rounded `--r-sheet`, square bottom corners at 1072px and under (the app had no sheet: a floating headline card and boxed job cards).
- [x] Header: translucent `--bg` with blur, the hairline fades in only after 48px of scroll (the app's header was solid white with a fixed rule).
- [x] Footer: sits under the sheet on the page background, 104px bottom padding, no top rule (the app had a full-width rule above it).
- [x] `html lang="en-AU"`, `viewport-fit=cover`, the prototype's meta description, per-page titles (`Jobs · Apply Smart` …).
- [x] Scroll padding (84px top, 96px bottom), `:focus-visible` 2px brand ring, the safe-area strip above the sticky header.
- [x] Reduced motion: everything static and instant (the prototype's reduced-motion block).
- [x] Gaps: art 12px under the header, sheet 16px under the art, at every width.

## Header and account menu

- [x] Signed out: one solid blue "Profile ▾" button (was "Add your profile ▾"); the chevron turns over when open.
- [x] Menu items with icons: Log in (opens the real sign-in) and Create profile (was "Make profile", no icons).
- [x] Signed in: a 44px avatar button with 34px navy initials and an "Account menu" label opens Your profile and Sign out (was a plain link to the profile; there was no sign-out in the header).
- [x] Sign out calls `supabase.auth.signOut()`, returns to Jobs and says "Signed out."
- [x] Menu panel: 220px, radius 16, shadow-2, `menuIn` 180ms; items 44px tall.
- [x] Keyboard: opening focuses the first item; ArrowUp/ArrowDown wrap, Home, End, Escape closes and returns focus, Tab closes; an outside click closes.
- [x] The avatar ring shows on the profile page and while its menu is open.
- [x] Under 460px the brand name and the How star hide; links 14px.

## Hero art and intro

- [x] Jobs art: the prototype's SVG exactly (viewBox `244 48 534 264`, floor ellipse `hfloor`, source cards' paths and delays).
- [x] How art and Profile art (mountain, ridge, mist mask, climber, flag, rocket) match the prototype.
- [x] Art sizes: Jobs `min(440px, max(260px, 56vw))`, How `min(222px, 31vw − 5px)`, Profile `min(560px, 100%)`.
- [x] Privacy has no art; its sheet sits 16px under the header.
- [x] Cinematic intro, once per page per session: the art eases to 1.04 while it plays, zooms back out, then the page scrolls smoothly to its content; cancelled by wheel, touch, key or click (nav clicks start a new one); off under reduced motion.
- [x] Jobs: source cards fly in and condense, the pulse, the cards land and float, the ring fills, the "Interview!" badge pops; the zoom-out follows the badge.
- [x] How: postings flow into the core, three scored roles come out, each earns its badge; then the step tour.
- [x] Profile: the climber walks the trail to 0.42 (no profile), 0.6 (reviewing) or 0.78 (confirmed); the rocket launches and hovers.

## Jobs page

- [x] Visitor headline card: the typewriter, the lede with **78%**, Add your profile and How it works.
- [x] Typewriter visitor lines: Straight from Aus employers → The best side of the job market → Shortlisted for you → Your next role starts here (was four other lines).
- [x] Typewriter scoring lines: Reading N jobs for you → Matching each one to your profile → Putting your best fits first → N matches found so far.
- [x] Typewriter ready lines: Your shortlist is ready → Every Australian job → Every Australian internship → Jobs shortlisted for you → Your shortlist is ready (was "Liam, your jobs are ranked and ready" …).
- [x] Typewriter plays each set once and settles on its last line (the app looped forever); scoring keeps cycling while it runs; a set already played this session shows its last line straight away.
- [x] Smart delete: deletes back only to the shared start ("Every Australian job" → "Every Australian " → "internship").
- [x] Timing: 28–54ms a letter, 50ms after a space, 150ms after a comma, 20ms a deleted letter, 160ms before typing, holds of 2.1s (first) and 1.8s.
- [x] One line, fitted: the font size comes from the longest line in the set, measured in the real font, refitted on resize and when the fonts load.
- [x] Caret: blinks while holding, steady while typing, gone once settled.
- [x] Screen readers get one steady line: the first while scoring, otherwise the last.
- [x] Scoring banner: pulsing dot, "Scoring your matches", "n of total", a 3px bar that grows by `scaleX` (was `width` %).
- [x] Done banner: green, a tick, "Your shortlist is ready, best match first", "y in Yours", fades out over 5s.
- [x] Confetti once when a scoring run completes, and the headline lifts 1.2%.
- [x] Search: 56px, radius 16, a 40px tint arrow button (was a solid blue button); a focus ring fades in.
- [x] Search prompt: "Search roles" under 420px; otherwise "What’s your next move?" when ready with a first name, else "What’s your dream role?".
- [x] Tabs: Yours, More roles, Clicked with no icons, three equal columns on a wash track; a white pill slides by transform only (was a navy pill with icons).
- [x] Tab change: the panel slides 12px and fades in over 320ms; the selected tab takes focus.
- [x] Feed: 22px from the card when signed in, 36px for a visitor; rows divided by hairlines, not boxed cards.

## Job rows

- [x] Row: 20px padding, hairline above, a 4% brand tint layer on hover and press, the hairline hides on hover.
- [x] Score ring: 52px, no tile behind it (was 58px on a tinted tile); brand from 75, slate below, faded under 50; graded jobs only.
- [x] The number counts up over 900ms (quartic) after 120ms; the arc draws over 1.1s.
- [x] Title 17px Figtree 600; company line `initial tile · company · location` with no "·" (the app joined them with " · ").
- [x] Chips 24px, fully round, 12.5px: type (sky), mode (lilac), posted (sand; mint for the 20 freshest).
- [x] Dealbreaker chips, red with a 12px circled "!", on graded jobs only, from the API.
- [x] Apply: solid blue, 40px (44px on phones), on every row; opens apply_url in a new tab at once, marks the job applied, the row slides out right in 200ms, toast with Undo.
- [x] Visitor lock: a 52px dashed ring with the target icon only (was a ring plus "Your match").
- [x] Phones (≤600px): Apply sits under the chips, in line with the title.
- [x] Rows rise 14px and fade in as they scroll into view, 45ms apart (up to 7); rows already shown don't replay.
- [x] Rows that arrive while scoring rise further and flash a brand outline once.
- [x] More roles for a signed-in user: ungraded, newest first, no ring and no dealbreakers.
- [x] Clicked: "Clicked on 4 Dec" and Move back.
- [x] Empty states: See which jobs are yours (visitor); Nothing clicked yet; Nothing matches that search + Clear search; Nothing here yet.

## How it works

- [x] AI-powered badge: tint pill with brand text in sentence case (was a navy pill in capitals).
- [x] Stats in one row divided by hairlines (was boxed tiles); they count up over 900ms, 90ms apart.
- [x] Steps as a list with a mini animation on the right of each: magnifier over an ad, ticked checklist, funnel with bouncing balls, filling score ring (was a 2×2 grid of boxes with no icons).
- [x] Step copy: "Every role read for its skills, level and must-haves." and "At least 250 roles closest to your profile."
- [x] Steps rise in 70ms apart; after the hero's last badge pops, a one-pass tour highlights each step in turn (1.9s, 1.5s, 1.9s, 1.4s), plays its icon, then settles.

## Profile

- [x] One sheet: the initials and name, then sections divided by hairlines, a 168px label column with an icon per section (Resume, Roles, Education, Experience, Projects) and the content in a second column; one left edge for every item.
- [x] Section names: Resume (was "Your resume"), Roles (was "What you’re looking for").
- [x] Resume row: PDF/DOC badge, file name, Replace; with no resume, a tint row "Add your resume for sharper matches." and Choose your resume.
- [x] Roles: chips and a dashed "+ Add" on the chip row; the role input appears only while adding or when there are none; Escape or leaving it empty closes it; Backspace removes the last chip.
- [x] Level: a segmented control on a wash track (Entry, Mid, Senior, Lead) with a white selected segment.
- [x] Education stacked: Institution, Degree and Graduation year labels above their fields; the year field 160px.
- [x] Experience timeline: the dots hang in the gutter between the columns, joined by a line; title, "· company", dates, points; on phones the dot moves inside and the company drops to its own line with no "·".
- [x] Projects: the part before the colon is the project's title, the rest its description.
- [x] Edit and remove icons fade to 60% until the row is hovered; "+ Add" under Experience and Projects.
- [x] No Account section and no account deletion; signing out moves to the avatar menu.
- [x] Review bar: "Looks right?" and Find my matches. Unsaved bar: "You have unsaved changes", Discard, Save and rescore.

## Add your profile

- [x] "Your dream job is one upload away", lede, Choose your resume, the basics toggle, the 78% proof.
- [x] The basics open as a section under the sheet's content (not a boxed card): Roles with its label, pill Level choices, Education with labels above, Create my profile.
- [x] "Add at least one role first" appears beside the button.

## Privacy Policy and footer

- [x] Keep the current (4 December) wording; "Delete everything" now says "by emailing [privacy email] from the address you signed up with", and "When you ask us to delete your account".
- [x] `[legal name and ABN]` and `[privacy email]` are plain bold placeholders.
- [x] `public/privacy.html` says the same.
- [x] Footer: Privacy Policy and © 2026 Apply Smart.

## Feedback and motion

- [x] Only transform and opacity animate; hover veils and press scale (0.96) answer within 90ms.
- [x] Page changes use the View Transitions API: the old page fades as the new one rises 10px.
- [x] Toast: dark, rises in, Undo for 6s; fades out in 160ms.
- [x] Dialogs: navy scrim, zoom in; parsing dialog steps and progress bar.

## Hardening (STEP 5)

- [x] Long titles and company names wrap without overflow; five role chips; many chips wrap.
- [x] Missing fields: no company, no location, no type, mode or date, no apply URL.
- [x] No jobs, no matches, a slow API (skeleton rows, no layout shift), a failing API (a calm error with Try again), offline.
- [x] No sideways scroll at 320px.

## How it was checked

- Side-by-side captures of every page and state at 390, 768 and 1280px are in [compare/](compare/): `before/` is the prototype beside the app as it was, `after/` beside the app now. Element boxes match the prototype's in all 36 states; what differs comes from the data (the mock jobs, and the longer, accurate privacy text).
- axe: no violations at 390 and 1280, signed out and in, including the menus, dialogs, toast and save bar.
- Lighthouse (mobile, production build): Jobs, How it works, Profile and Privacy each score performance 98, accessibility 100, best practices 100; CLS 0.006 or less; no long tasks.
- Every target is at least 44px; the whole app works by keyboard alone with a visible focus ring; the e2e journey passes on desktop, tablet and phone against the real local stack, and the clickthrough passes again with reduced motion.

## Deliberate differences

- **Real data, not the prototype's.** Job types use the API's names ("Contract", where the prototype says "Fixed-term"); a signed-out visitor's empty More roles tab says there are no open roles yet; the finished banner keeps the app's message when nothing made the shortlist; a resume whose file name this device doesn't know shows as "Your resume", and Word files get a DOC badge.
- **Nothing shows for a missing field.** No orphan "·" when an experience has no company, and no empty list when it has no points.
- **Apply is a link** (`<a target="_blank">`), so it opens the employer's page at once and works with middle-click; screen readers hear a comma between company and location, which the prototype only shows as space.
- **Leaving the role field adds what was typed**, as Enter does, so a role typed and tabbed past isn't lost. Five roles is a silent cap, as in the prototype.
- **The sign-in dialog has a close button**, as the app's other dialogs do; Escape and the scrim still close it.
- **Level answers the arrow keys** (one Tab stop, as a radio group should); the prototype only took clicks.
- **Invisible hit areas.** Small links and buttons get a transparent 44px tap area; nothing is drawn differently.
- **Fonts don't hold up the first paint.** Figtree and Inter load after it, with Arial resized to their measurements so nothing shifts when they arrive.
- **Pages don't slide by direction.** Every page change is the same fade and rise.
- **The avatar shows "Y"** when the profile has no name yet.
- **The privacy text stays accurate**: matching uses no AI scoring, and jobs are described as listed by third parties.
- Besides transform and opacity, the only things that animate are the prototype's own line-draws (SVG `stroke-dashoffset`) and the confetti, drawn on a canvas as in the prototype.
