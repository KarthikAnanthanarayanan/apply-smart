# Apply Smart journey

Every step and state of `design/prototype.dc.html`, and what the React app does for each. A ticked box is built and
checked in the browser. Items the backend has no data for are listed at the end with the reason.

## Navbar

- [x] Logo and "Apply Smart" go to the feed (the name hides below 400px wide)
- [x] "Jobs" link, underlined in brand blue while the feed is showing
- [x] "How it works" quiet link opens the drawer (collapsed at first): jobs read, employer boards, jobs scored for you once signed in, then steps 01 to 04
- [x] The drawer's figures come from `GET /api/v1/stats` and, when signed in, `GET /api/v1/profile`
- [x] Visitor: "Add your resume" button, which opens the profile view with the toast "Add your resume to unlock your scores and reasons."
- [x] Ready: initials avatar, ringed while the profile view is showing
- [x] Header turns solid with a bottom line once scrolled past the hero, and the docked search ("Search jobs…") appears in it on the feed

## Visitor feed

- [x] Hero: mountain, dotted trail, climber placed along the trail and climbing as you scroll, waving flag, drifting rocket (smaller hero for returning visitors)
- [x] Upload card: "Your next climb starts here.", the slogan, the line about 11,000+ open roles on 1,000+ employers’ own careers sites, and "Add your resume"
- [x] Big search box ("Search by job title or company") with an arrow button
- [x] Newest jobs from `GET /api/v1/jobs`, more pages loaded as you scroll
- [x] Job card: locked "Your match" ring, title, company initial, company and location, Apply link to the employer's site
- [x] Blurred preview with "See why you'd fit", which goes to the profile view with the toast
- [x] Cards slide in as they scroll into view
- [x] Floating bar "Get your personal matches" with "Add your resume" and close, once the upload card is off screen; closing it lasts for the session
- [x] Back-to-top button after two screens of scrolling

## Search

- [x] Keyword search: Enter or the arrow button lists the jobs whose title or company contains every word (`GET /api/v1/jobs?q=`)
- [x] Emptying the box clears the search
- [x] Nothing found: "Nothing matches that search" and "Clear search"
- [x] The same keywords filter a signed-in user's matches through `GET /api/v1/matches?q=`

## Sign in (added: the prototype has no sign-in step)

- [x] Choosing a resume while signed out opens the dialog to sign in with Google or an emailed one-time code
- [x] Email: "Email me a code", then the 6-digit code, then the upload carries on with the chosen file
- [ ] Google: back from Google, the dialog asks for the resume again (built, but not run: the Supabase project has the Google provider turned off, so the button is hidden until it is turned on)
- [x] Wrong or expired code, and failed sends, show the error under the field

## Upload and parsing

- [x] Profile view for a visitor: "All we need is your resume." and "Add your resume" (drag and drop too, the card outline turns blue; dropping a file checked, the outline colour only by reading the code)
- [x] Not a PDF or Word file: "That file isn't a PDF or Word document."; over 10 MB: "That file is over 10 MB. Try a smaller PDF."
- [x] `POST /api/v1/resume`, then the "Reading your resume" dialog with its four steps and progress bar while `GET /api/v1/resume` is polled
- [x] A failed parse goes back to "Add your resume" with the reason
- [x] Ready: the profile view in review mode

## Confirm

- [x] Review note: "We filled this in from your resume. Check it over…"
- [x] Roles chips (up to 5, Enter adds, Backspace removes the last, × removes one), level choice
- [x] Education, experience and projects as read from the resume
- [x] Floating bar "Looks right?" with "Find my matches", which sends `POST /api/v1/profile/confirm`
- [x] Role or level missing: the error is shown and nothing is sent

## Scoring

- [x] After confirming: the feed with the hero search, and the live bar "Scoring your matches · N scored" while `GET /api/v1/profile` says scoring
- [x] New matches slide in with a blue flash as they arrive
- [x] Done: "All N jobs scored", then the bar goes

## Personal feed

- [x] "Your matches" from `GET /api/v1/matches`, best score first, more pages as you scroll
- [x] Score ring filling to the score, the number counting up, navy for 75+, slate below, faded below 50
- [x] "Why you'd fit" and "Before you apply" notes
- [x] Hero search and docked search as for visitors

## Applied (added: the prototype has no Applied list)

- [x] Two tabs above the feed, "Your matches (n)" and "Applied (n)", with counts from `GET /api/v1/matches`; arrow keys move between them
- [x] Apply opens the employer's page and marks the match applied (`POST /api/v1/matches/:jobId/applied`): the card fades out of "Your matches" and the toast says "Moved to Applied · Undo"
- [x] Undo, or "Not applied? Move back" on an applied card, moves it back (`DELETE /api/v1/matches/:jobId/applied`)
- [x] Applied cards show "Applied on 4 Dec" and keep their score and notes, most recently applied first
- [x] A failed request puts the card back where it was and says why
- [x] Empty states: "You’re all caught up" when every match is applied to, "Nothing applied yet" on an empty Applied tab
- [x] Saving the profile rescores the open matches and keeps the applied ones

## Profile

- [x] Header card: initials, name (or "Your profile"), the line about rescoring
- [x] "Your resume" card with "Replace", which runs the upload again
- [x] "What you're looking for": roles and level
- [x] Unsaved changes: the save row and the floating bar "You have unsaved changes" with "Discard" and "Save and rescore"
- [x] Saved: "All changes saved. Your feed is up to date." and the toast "Saved. Your feed has been rescored."
- [x] Account: "Signed in as …"

## Delete account

- [x] "Delete my account and start over", then the confirmation with "Keep my account" (focused) and "Delete and start over"
- [x] `DELETE /api/v1/account`, signs out, back to the visitor's profile view with the toast "Your account and data were deleted."

## Empty, loading and error states

- [x] Loading: skeleton job cards
- [x] No jobs or matches yet: the empty card
- [x] API or network error: the message and "Try again"
- [x] Rate limited: the API's "Try again in N seconds" message

## Accessibility and layout

- [x] Labels on every field, visible focus ring, dialogs trap focus and return it to the opener, Escape closes them
- [x] Text contrast at least 4.5:1 (axe-core on the visitor, sign-in, review, matches and profile screens)
- [x] Every action reachable by keyboard
- [x] Reduced motion: no animation, no parallax, cards shown at once
- [x] Phone (375px), tablet (768px) and desktop (1440px) widths checked, and the Playwright journey runs at all three (the prototype file needs its design runtime, so it was compared by its markup and CSS rather than rendered side by side)

## Left out, and why

See the "Left out" section of `README.md`.
