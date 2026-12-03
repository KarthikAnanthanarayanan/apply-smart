# Apply Smart journey

Every step and state of `docs/design/apply-smart-prototype.html`, and what the React app does for each. A ticked box is
built and checked by `e2e/clickthrough.spec.ts` against the mocked API (`npm run e2e:clickthrough`).

## Header and pages

- [x] Logo, then "Jobs" and "✦ How it works" (blue underline on the current page), then "Add your profile"
- [x] Once there's a profile, "Add your profile" becomes the initials avatar; there's no Profile link
- [x] `#jobs`, `#how`, `#profile` and `#privacy`, with Back and Forward; pages swap with the View Transitions API
  (old page out in 130ms, new page in over 260ms after 110ms), forward along jobs → how → profile → privacy
- [x] Hero art per page, played on every visit: postings pulled into the card stack on Jobs, the AI core on How it
  works, the climber walking up the mountain on the profile pages, none on Privacy
- [x] Footer: "Privacy Policy", then "© 2026 Apply Smart"

## Jobs

- [x] Visitor: "The best side of the job market" with "Add your profile" and "✦ How it works", the search box under it
- [x] Signed in: "{First name}, your jobs are ranked and ready" with "What’s your next move?"
- [x] Tabs Yours (60 or more), More roles and Clicked, with the sliding navy pill and arrow keys
- [x] Visitors: More roles is the public feed, newest posted first; Yours asks for a profile; Clicked is kept on the device
- [x] Card: score ring (brand from 75, slate from 50, faded below), title, company · location, tags for job type (blue),
  work mode (teal) and "Posted N days ago" (green when one of the freshest 20, grey otherwise); a tag with no value is hidden
- [x] "Why you’d fit" and "Before you apply"; a visitor sees the locked score and "See why you’d fit"
- [x] Apply opens the employer's page in a new tab, saves to Clicked, slides the card out and shows the toast with Undo
- [x] Clicked cards say "Clicked on 4 Dec" with "Move back"
- [x] Cards slide in once as they scroll into view, and the score counts up
- [x] Live scoring: straight to Jobs after confirming; matches arrive one at a time, best first, every 650ms, then
  "All N jobs scored. Best match first."
- [x] Search by keyword; "Nothing matches that search" with "Clear search"; the other empty states

## How it works

- [x] Jobs read nightly, employer sites, and "scored for you" once there's a profile, from `GET /api/v1/stats`
- [x] Steps 01 to 04

## Add your profile and Profile

- [x] "Your dream job is one upload away", "Choose your resume", the 78% block
- [x] "No resume handy? Fill in the basics": roles, level, education, "Create my profile" (needs a role)
- [x] Sign in when a visitor first saves (the prototype has no accounts)
- [x] The parsing dialog's four steps and progress bar; it can't be closed while reading
- [x] Review: Profile with "Looks right? Find my matches"
- [x] Profile: name, resume with Replace, roles and level, education, experience (edit, remove, + Add), projects (one
  description each, + Add), account with delete
- [x] The save bar appears only when something changed: "Discard" and "Save and rescore"
- [x] Delete: "Keep my account" (focused, and focus returns) or "Delete and start over"

## Privacy

- [x] The policy word for word, with `[legal name and ABN]` and `[privacy email]` highlighted; contents links scroll

## Interaction and layout

- [x] Hover, 0.97 press and the navy focus ring on every control; spinners on Create, Find my matches, Save and Delete
- [x] Dialogs scale in and out, trap focus, close on Escape and return focus; toasts rise in and fade out
- [x] Reduced motion: no page animation, no hero intro, cards shown at once, no count-up
- [x] 360, 768 and 1280px: no sideways scroll, the header on one row, Apply across the card on phones
