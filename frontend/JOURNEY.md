# Apply Smart journey

Every step and state of `design/prototype.dc.html`, and what the React app does for each. A ticked box is built and
checked in the browser. Items the backend has no data for are listed at the end with the reason.

## Navbar

- [x] Logo and "Apply Smart" go to the feed (the name hides below 400px wide)
- [x] "Jobs" link, underlined in brand blue while the feed is showing
- [x] "How it works" button opens the drawer: jobs read, employer boards, jobs scored for you, then steps 01 to 04
- [x] The drawer's figures come from `GET /api/v1/stats` and, when signed in, `GET /api/v1/profile`
- [x] Visitor: "Add your resume" button, which opens the profile view with the toast "Add your resume to unlock your scores and reasons."
- [x] Ready: initials avatar, ringed while the profile view is showing
- [x] Header turns solid with a bottom line once scrolled past the hero, and the docked search ("Ask for a role…") appears in it on the feed

## Visitor feed

- [x] Hero: mountain, dotted trail, climber placed along the trail and climbing as you scroll, waving flag, drifting rocket (smaller hero for returning visitors)
- [x] Upload card: "Your next climb starts here.", the line about 11,000+ jobs from 1,000+ employers, and "Create my profile"
- [x] Big search box ("What kind of role are you after?…") with "Powered by" Gemini mark and arrow button
- [x] Newest jobs from `GET /api/v1/jobs`, more pages loaded as you scroll
- [x] Job card: locked "Your match" ring, title, company initial, company and location, Apply link to the employer's site
- [x] Blurred preview with "See why you'd fit", which goes to the profile view with the toast
- [x] Cards slide in as they scroll into view
- [x] Floating bar "Get your personal matches" with "Create my profile" and close, once the upload card is off screen; closing it lasts for the session
- [x] Back-to-top button after two screens of scrolling

## Search

- [x] Enter or the arrow button sends the words to `POST /api/v1/search`
- [x] While waiting: the question in a bubble and "Looking through today's roles…"
- [x] Reply: "Here are N roles that fit." (and "Your best matches are first." when signed in), then the chips it searched for
- [x] Removing a chip searches again without it; "Start over" clears the search
- [x] Nothing found: "Nothing matches that search", three example searches, "Clear search"
- [x] The same chips filter a signed-in user's matches through `GET /api/v1/matches`

## Sign in (added: the prototype has no sign-in step)

- [x] Choosing a resume while signed out opens the dialog to sign in with Google or an emailed one-time code
- [x] Email: "Email me a code", then the 6-digit code, then the upload carries on with the chosen file
- [ ] Google: back from Google, the dialog asks for the resume again (built, but not run: the Supabase project has the Google provider turned off, so the button is hidden until it is turned on)
- [x] Wrong or expired code, and failed sends, show the error under the field

## Upload and parsing

- [x] Profile view for a visitor: "All we need is your resume." and "Choose your resume" (drag and drop too, the card outline turns blue; dropping a file checked, the outline colour only by reading the code)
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
