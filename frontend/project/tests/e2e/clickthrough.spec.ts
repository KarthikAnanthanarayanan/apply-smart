import { expect, test, type Page, type Route } from "@playwright/test";
import { baseURL } from "./env";
import { FEED, JOBS, mockApi, MORE, SHORTLIST } from "./mockApi";

// Every control and page change against the mocked API (tests/e2e/mockApi.ts), so it runs without the database or Gemini.
// The visitor's passes run on every project (desktop, tablet, phone); the signed-in ones on the desktop. SHOTS_DIR, if
// set, saves each page at 320, 360, 390, 768 and 1280px wide.

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
// The header's account menu: Profile ▾ for a visitor, the initials once signed in.
async function menu(page: Page, item: string) {
  await page.locator("#cta, #avatar").click();
  await page.getByRole("menu", { name: "Account" }).getByRole("menuitem", { name: item }).click();
}
const card = (page: Page, title: string) => page.locator("article.job", { has: page.getByRole("heading", { name: title, exact: true }) });

// Off to the provider and straight back (mockApi.ts): the page reloads, signed in, where it was.
async function signIn(page: Page, provider: "Google" | "Microsoft" = "Google") {
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  await dialog.getByRole("button", { name: `Continue with ${provider}` }).click();
}

const desktopOnly = () => test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "one pass is enough"));

test.describe("a visitor", () => {
  test("a visitor browses, clicks Apply, moves pages both ways and reads the policy", async ({ page, context }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
    await expect(page).toHaveTitle("Jobs · ApplyAhead");
    // The hero's front card is a full-time job
    await expect(page.locator(".art-main text").filter({ hasText: "Full-time" })).toHaveCount(3);
    await expect(page.locator(".art-main text").filter({ hasText: "Grad program" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "More roles" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel").getByRole("heading", { level: 2 })).toHaveText("More roles");

    // Newest first. Tags: type in blue, mode in teal, the date green when fresh and grey when not; a null value has no
    // tag. The employer's logo, or its initial; the place, with "+3" for a job in several; the pay, when the ad says.
    await expect(page.locator("article.job h3")).toHaveText(FEED.map((j) => j.title));
    const grad = card(page, "2028 Technology Graduate Program");
    await expect(grad.locator('.mc[data-c="blue"]')).toHaveText("Graduate program");
    await expect(grad.locator('.mc[data-c="teal"]')).toHaveText("Hybrid");
    await expect(grad.locator('.mc[data-c="green"]')).toHaveText("Posted 1 day ago");
    await expect(grad.locator(".co")).toHaveText("Brightwater Bank, Sydney NSW +3");
    await expect(grad.locator(".pay-t")).toHaveText("Pay: $78k–$85k");
    await expect(grad.locator(".logo img")).toHaveJSProperty("naturalWidth", 96);
    await expect(grad.locator(".logo img")).toHaveAttribute("loading", "lazy");
    await expect(card(page, "Winter Software Engineering Intern 2027").locator(".logo")).toHaveText("H"); // its logo failed
    await expect(card(page, "IT Support Analyst").locator(".logo")).toHaveText("P"); // it has none
    await expect(card(page, "Software Engineer (12-month contract)").locator('.mc[data-c="blue"]')).toHaveText("Fixed-term");
    await expect(card(page, "Retail Assistant").locator(".co")).toHaveCount(0); // no company, no place
    await expect(card(page, "Retail Assistant").locator(".pay-t")).toHaveCount(0);
    await card(page, "Management Accountant").scrollIntoViewIfNeeded();
    await expect(card(page, "Management Accountant").locator('.mc[data-c="slate"]')).toHaveText("Posted 5 weeks ago");
    await card(page, "Commercial Electrician").scrollIntoViewIfNeeded();
    await expect(card(page, "Commercial Electrician").locator(".mc")).toHaveText(["On-site"]);
    await card(page, "Registered Nurse, Surgical").scrollIntoViewIfNeeded();
    await expect(card(page, "Registered Nurse, Surgical").locator(".mc")).toHaveText(["Full-time", "Posted 2 days ago"]);
    await page.evaluate(() => window.scrollTo(0, 0));

    // Search filters by keyword
    const search = page.getByRole("searchbox");
    await search.fill("intern");
    await expect(page.locator("article.job")).toHaveCount(3); // Internal Engineering too: a keyword match
    await search.fill("zzz");
    await expect(page.getByRole("heading", { name: "Nothing matches that search" })).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(page.locator("article.job")).toHaveCount(JOBS.length);

    // The tabs count their jobs; the arrow keys move between them
    await expect(page.getByRole("tab", { name: "More roles" })).toHaveText(`More roles, ${JOBS.length} jobs`);
    await expect(page.getByRole("tab", { name: "Applied" })).toHaveText("Applied"); // no count when there are none
    await page.getByRole("tab", { name: "More roles" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("tab", { name: "Yours" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "Applied" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "More roles" }).click();

    // Yours and Applied, and the pill moves
    await page.getByRole("tab", { name: "Yours" }).click();
    await expect(page.getByRole("heading", { name: "See which jobs are yours" })).toBeVisible();
    await expect(page.locator(".notice p")).toHaveText(
      "Add your profile and every job gets a match score, so the ones most likely to land you an interview rise to the top.",
    );
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();
    await page.getByRole("tab", { name: "More roles" }).click();

    // Apply opens the employer's page in a new tab, the card flies to Applied, Undo brings it back
    const popup = context.waitForEvent("page");
    await card(page, "Data Engineering Intern").getByRole("link", { name: /Apply/ }).click();
    expect((await popup).url()).toBe(JOBS[1]!.applyUrl);
    await (await popup).close();
    await expect(page.getByRole("status")).toContainText("Opened Kestrel Data’s careers page. Saved to Applied.");
    await expect(page.getByRole("tab", { name: "Applied" })).toHaveText("Applied, 1 job");
    await expect(card(page, "Data Engineering Intern")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(1);
    await card(page, "Data Engineering Intern").getByRole("link", { name: /Apply/ }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(0);
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(card(page, "Data Engineering Intern").locator(".mc[data-c=done]:visible")).toHaveText(/^Applied \d{1,2} [A-Z][a-z]{2}$/);
    await expect(card(page, "Data Engineering Intern").getByRole("link", { name: /^Open again/ })).toBeVisible();
    await page.reload();
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(1); // kept on the device
    await card(page, "Data Engineering Intern").getByRole("button", { name: "Move back" }).click();
    await expect(page.getByRole("status")).toContainText("Moved back to your jobs.");
    await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();

    // Pages, both ways: header, buttons, browser Back and Forward
    await nav(page).getByRole("button", { name: "Why you’re ahead" }).click();
    await expect(page).toHaveURL(/#how$/);
    await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
    await expect(page).toHaveTitle("Why you’re ahead · ApplyAhead");
    await expect(page.locator(".stat b").first()).toHaveText("14,774");
    await expect(page.getByText("Every night we check 1,132 career sites from small startups to big companies.")).toBeVisible();
    await expect(page.getByText("before anyone else has seen them")).toBeVisible();
    await expect(nav(page).getByRole("button", { name: "Why you’re ahead" })).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
    await nav(page).getByRole("button", { name: "Jobs" }).click();
    await expect(page.locator(".how-btn")).toHaveText("Why you’re ahead");
    await expect(page.locator(".how-btn svg.star")).toHaveCount(1);
    await page.locator(".how-btn").click();
    await expect(page).toHaveURL(/#how$/);
    await page.getByRole("link", { name: "ApplyAhead, go to Jobs" }).click();
    await expect(page).toHaveURL(/#jobs$/);

    // Privacy: footer link, contents links, placeholders, back to jobs; no hero
    await page.getByRole("link", { name: "Privacy Policy" }).click();
    await expect(page).toHaveURL(/#privacy$/);
    await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
    await expect(page).toHaveTitle("Privacy Policy · ApplyAhead");
    await expect(page.locator(".fill")).toHaveText(["[legal name and ABN]", "[privacy email]", "[privacy email]"]);
    await expect(page.getByText("To keep track of the jobs you’ve applied to.")).toBeVisible();
    await expect(page.locator(".hero")).toBeHidden();
    await page.getByRole("button", { name: "Contact and complaints" }).click();
    await expect(page.getByRole("heading", { name: "Contact and complaints" })).toBeFocused();
    await page.getByRole("link", { name: "Back to jobs" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await page.goto("/#privacy");
    await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
  });

  test("a visitor's See score opens Add your profile with Choose your resume ready", async ({ page }) => {
    await mockApi(page);
    await page.goto("/");
    const tease = card(page, "Registered Nurse, Surgical").getByRole("button", { name: /^See score for Registered Nurse, Surgical/ });
    await expect(tease).toHaveText("See score");
    await tease.click();
    await expect(page).toHaveURL(/#profile$/);
    await expect(page.locator(".welcome .upl input")).toBeFocused();
    await expect(page.locator("html")).toHaveClass(/nudge-upload/);
    await page
      .locator(".welcome .upl input")
      .setInputFiles({ name: "liam.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    await expect(page.locator("html")).not.toHaveClass(/nudge-upload/);
  });
});

test.describe("click-through", () => {
  desktopOnly();

  test("a visitor fills in the basics, signs in, watches matches arrive, edits the profile, uploads a resume, signs out and logs in again", async ({
    page,
    context,
  }) => {
    const api = await mockApi(page, 2, 0, { first: 3 }); // the matches come over several events
    await page.goto("/");
    // The account menu: arrows move through it, Escape closes it and focus goes back, a click elsewhere closes it
    await page.getByRole("button", { name: "Profile", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Log in" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Create profile" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Log in" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Profile", exact: true })).toBeFocused();
    await expect(page.getByRole("button", { name: "Profile", exact: true })).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Profile", exact: true }).click();
    await page.locator(".feed").click({ position: { x: 4, y: 4 } });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await menu(page, "Create profile");
    await expect(page).toHaveURL(/#profile$/);
    await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
    await expect(page).toHaveTitle("Add your profile · ApplyAhead");
    await expect(page.locator(".proof strong")).toHaveText("78%");
    await expect(page.locator(".cta")).toHaveCount(1); // only the header's menu, which keeps Log in, on its own page

    await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
    await expect(page.getByLabel("Roles")).toBeFocused();
    await page.getByRole("button", { name: "Create my profile" }).click();
    await expect(page.getByRole("alert")).toHaveText("Add at least one role first");
    await page.getByLabel("Roles").fill("Software Engineer");
    await page.keyboard.press("Enter");
    await page.getByLabel("Roles").fill("Data Analyst");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Remove Data Analyst" }).click();
    await page.getByRole("radio", { name: "Mid" }).click();
    await page.getByPlaceholder("Institution").fill("UNSW");
    await page.getByPlaceholder("Degree").fill("Bachelor of Computer Science");
    await page.getByPlaceholder("Graduation year").pressSequentially("20x27");
    await expect(page.getByPlaceholder("Graduation year")).toHaveValue("2027");

    // Sign in is asked for; Esc closes it and focus goes back
    const create = page.getByRole("button", { name: "Create my profile" });
    await create.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(create).toBeFocused();
    await create.click();
    await signIn(page);

    // Straight to Jobs; matches arrive one at a time, best first
    await expect(page).toHaveURL(/#jobs$/);
    // The headline says what scoring is doing, and the banner under it counts the shortlist
    await expect(page.getByRole("heading", { level: 1, name: "Reading 14,774 jobs for you" })).toBeVisible();
    await expect(page.locator(".scan[data-state=busy] .scan-msg")).toHaveText("Scoring your matches");
    await expect(page.locator(".scan-num")).toHaveText(new RegExp(`^\\d{1,3}% · \\d+ of ${JOBS.length}$`));
    await expect(page.locator(".scan-num b")).toHaveText(/^\d{1,3}%$/);
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");
    expect(api.confirms[0]).toMatchObject({
      wanted_roles: ["Software Engineer"],
      level: "mid",
      education: [{ qualification: "Bachelor of Computer Science", institution: "UNSW", graduation_year: 2027, completed: false }],
    });
    await expect(page.locator("article.job.arrive").first()).toBeVisible();
    await expect(page.locator(".skel")).toHaveCount(0);
    const firstTwo = await page.locator("article.job h3").allTextContents();
    expect(firstTwo[0]).toBe("2028 Technology Graduate Program");
    const banner = page.locator(".scan").getByRole("status");
    await expect(banner).toHaveText(`Your shortlist is ready, best match first. ${SHORTLIST.length} in Yours.`, {
      timeout: 30_000,
    });
    await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible();
    await expect(page.locator(".scan")).toHaveCount(0, { timeout: 10_000 }); // it fades, and there's no toast
    // Yours: every graded job, best first, each with its score ring
    await expect(page.locator("article.job h3")).toHaveText(SHORTLIST.map((j) => j.title));
    await expect(card(page, "2028 Technology Graduate Program").getByRole("img", { name: "Match score 91 out of 100" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveText(`Yours, ${SHORTLIST.length} jobs`);
    // More roles: the jobs not graded, newest first, with no score
    await page.getByRole("tab", { name: "More roles" }).click();
    await expect(page.locator("article.job h3")).toHaveText(MORE.map((j) => j.title));
    await expect(page.getByRole("img", { name: /Match score/ })).toHaveCount(0);

    // Apply on a match: saved to applied_at, Undo clears it
    await page.getByRole("tab", { name: "Yours" }).click();
    const popup = context.waitForEvent("page");
    await card(page, "Junior Data Analyst").getByRole("link", { name: /Apply/ }).click();
    await popup;
    await expect(card(page, "Junior Data Analyst")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, "Junior Data Analyst")).toHaveCount(1);
    await expect.poll(() => api.appliedCalls).toEqual([`POST ${JOBS[5]!.jobId}`, `DELETE ${JOBS[5]!.jobId}`]);

    // Apply on a More roles job: saved to Applied with no score; Move back returns it to More roles
    const other = MORE[0]!;
    await page.getByRole("tab", { name: "More roles" }).click();
    const opened = context.waitForEvent("page");
    await card(page, other.title).getByRole("link", { name: /Apply/ }).click();
    await opened;
    await expect(card(page, other.title)).toHaveCount(0);
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(card(page, other.title)).toHaveCount(1);
    await expect(card(page, other.title).getByRole("img", { name: /Match score/ })).toHaveCount(0);
    await card(page, other.title)
      .getByRole("button", { name: /Move back/ })
      .click();
    await expect(card(page, other.title)).toHaveCount(0);
    await page.getByRole("tab", { name: "More roles" }).click();
    await expect(card(page, other.title)).toHaveCount(1);
    await expect.poll(() => api.appliedCalls.slice(2)).toEqual([`POST ${other.jobId}`, `DELETE ${other.jobId}`]);

    // Why you’re ahead counts the user's matches
    await nav(page).getByRole("button", { name: "Why you’re ahead" }).click();
    await expect(page.getByText("scored for you")).toBeVisible();

    // Profile: avatar, name, a section for each part; the save bar only once something changed
    await menu(page, "Your profile");
    await expect(page.getByRole("heading", { name: "Liam Nguyen" })).toBeVisible();
    await expect(page).toHaveTitle("Your profile · ApplyAhead");
    await expect(page.locator(".pcard > h2")).toHaveText(["Resume", "Roles", "Education", "Experience", "Projects"]);
    await expect(page.getByRole("heading", { name: "Account" })).toHaveCount(0);
    // Roles: "+ Add" opens the field; Enter adds, Escape closes it and focus goes back
    await page.getByRole("button", { name: "Add a role" }).click();
    await expect(page.getByLabel("Roles")).toBeFocused();
    await page.getByLabel("Roles").fill("Data Analyst");
    await page.keyboard.press("Enter");
    await expect(page.locator(".tag")).toHaveText(["Software Engineer", "Data Analyst"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Add a role" })).toBeFocused();
    await page.getByRole("button", { name: "Remove Data Analyst" }).click();
    await expect(page.locator(".fbar")).toHaveCount(0);
    await expect(page.locator(".fbar")).toHaveCount(0);
    await page.getByRole("radio", { name: "Senior" }).click();
    await expect(page.locator(".fbar")).toContainText("You have unsaved changes");
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.locator(".fbar")).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Mid" })).toHaveAttribute("aria-checked", "true");

    await page.getByRole("button", { name: "Add experience" }).click();
    await expect(page.getByPlaceholder("Job title")).toBeFocused();
    await page.getByPlaceholder("Job title").fill("Casual Crew Member");
    await page.getByPlaceholder("Company").fill("Boost Juice");
    await page.getByPlaceholder("e.g. Feb 2024 – present").fill("Mar 2023 – Nov 2025");
    await page.getByPlaceholder("What you did, one per line").fill("Served 200+ customers a shift\nTrained 5 new starters");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("Trained 5 new starters")).toBeVisible();
    await expect(page.getByText("Mar 2023 – Nov 2025")).toBeVisible();
    await page.getByRole("button", { name: "Add project" }).click();
    await page.getByPlaceholder("Describe the project").fill("BusTime Bot: a Discord bot for Sydney bus arrivals.");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await expect(page).toHaveURL(/#jobs$/); // Jobs opens on Yours, rescoring
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".scan[data-state=busy]")).toBeVisible();
    await expect(page.locator(".fbar")).toHaveCount(0);
    await expect
      .poll(() => api.confirms[1])
      .toMatchObject({
        experience: [
          {
            title: "Casual Crew Member",
            company: "Boost Juice",
            start: "2023-03",
            end: "2025-11",
            highlights: ["Served 200+ customers a shift", "Trained 5 new starters"],
          },
        ],
        projects: [{ name: "BusTime Bot", description: "BusTime Bot: a Discord bot for Sydney bus arrivals." }],
      });
    await menu(page, "Your profile");
    await page.getByRole("button", { name: "Remove Casual Crew Member" }).click();
    await expect(page.locator(".fbar")).toContainText("You have unsaved changes");
    await page.getByRole("button", { name: "Discard" }).click();

    // A resume: the parsing dialog's four steps, then the review bar
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: "liam.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    const parsing = page.getByRole("dialog");
    await expect(parsing.getByRole("heading", { name: "Reading your resume" })).toBeVisible();
    await expect(parsing.locator(".msteps li")).toHaveCount(4);
    await expect(parsing.locator(".hype")).toHaveText("This is LinkedIn on steroids."); // a motivating line above the steps
    await page.keyboard.press("Escape");
    await expect(parsing).toBeVisible(); // can't be closed while reading
    await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 15_000 });
    await expect(page.getByPlaceholder("Institution")).toHaveValue("University of New South Wales");
    await expect(page.getByPlaceholder("Degree")).toHaveValue("Bachelor of Computer Science");
    await expect(page.getByPlaceholder("Graduation year")).toHaveValue("2027");
    await expect(page.getByText("Expected 2027")).toBeVisible();
    await expect(page.getByText("Dec 2025 – Feb 2026")).toBeVisible();
    await expect(page.getByText("2023 – Present")).toBeVisible();
    await expect(page.getByText("liam.pdf")).toBeVisible();
    await page.getByRole("button", { name: "Find my matches" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.locator(".scan").getByRole("status")).toContainText("Your shortlist is ready, best match first", { timeout: 30_000 });

    // Sign out from the account menu, then Log in again from it
    await menu(page, "Sign out");
    await expect(page.locator(".toast")).toContainText("Signed out.");
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.locator(".avatar")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
    await menu(page, "Log in");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Log in" })).toBeVisible();
    await dialog.getByRole("button", { name: "Continue with Microsoft" }).click();
    await expect(page.locator(".toast")).toContainText("Signed in as liam@example.com.");
    await expect(page).toHaveURL(/\/#jobs$/); // back where they logged in from, the code gone from the address
    // Microsoft is asked for the email address: every account has one.
    expect(api.signIns).toEqual([
      { provider: "google", scopes: null },
      { provider: "azure", scopes: "email profile" },
    ]);
    await expect(page.locator(".scan")).toHaveCount(0); // the last run's banner went with the sign-out
    await expect(page.locator(".avatar")).toHaveText("LN Account menu");
  });

  test("a cancelled sign-in keeps the visitor's draft and asks again; tried again, the profile saves as drafted", async ({ page }) => {
    const api = await mockApi(page, 2);
    await page.goto("/#profile");
    await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
    await page.getByLabel("Roles").fill("Software Engineer");
    await page.keyboard.press("Enter");
    await page.getByRole("radio", { name: "Senior" }).click();
    await page.getByPlaceholder("Institution").fill("UNSW");

    // Cancelled at Google, which sends them back with access_denied
    const cancelled = (route: Route) => {
      const back = new URL(new URL(route.request().url()).searchParams.get("redirect_to")!);
      back.search = "?error=access_denied&error_description=";
      return route.fulfill({ status: 302, headers: { location: back.toString() } });
    };
    await page.route("**/auth/v1/authorize**", cancelled);
    await page.getByRole("button", { name: "Create my profile" }).click();
    await signIn(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("alert")).toHaveText("Sign-in was cancelled. Choose Google or Microsoft to try again.");
    await expect(dialog.getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
    await expect(page).toHaveURL(/\/#profile$/); // the same page, the error gone from the address
    await expect(page.getByPlaceholder("Institution")).toHaveValue("UNSW");
    expect(api.confirms).toEqual([]);

    await page.unroute("**/auth/v1/authorize**", cancelled);
    await dialog.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");
    expect(api.confirms[0]).toMatchObject({ wanted_roles: ["Software Engineer"], level: "senior", education: [{ institution: "UNSW" }] });
  });

  test("a resume chosen before signing in is read once the visitor is back from Microsoft", async ({ page }) => {
    await mockApi(page);
    await page.goto("/#profile");
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name: "liam.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
    await signIn(page, "Microsoft");
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Reading your resume" })).toBeVisible();
    await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 15_000 });
    await expect(page.getByText("liam.pdf")).toBeVisible();
  });

  test("with reduced motion, cards show at once and pages swap without animation", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 }, baseURL });
    const page = await context.newPage();
    await mockApi(page);
    await page.goto("/");
    await expect(page.locator("article.job.instant")).toHaveCount(JOBS.length);
    await expect(page.locator(".hero.play")).toHaveCount(0);
    await nav(page).getByRole("button", { name: "Why you’re ahead" }).click();
    await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
    await context.close();
  });
});

// Signs up with the basics (one role) and waits for the first scoring run to finish.
async function signUp(page: Page) {
  await page.goto("/#profile");
  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  await page.getByLabel("Roles").fill("Software Engineer");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await signIn(page);
  await expect(page.locator(".scan[data-state=done]")).toBeVisible({ timeout: 30_000 });
}
const toast = (page: Page) => page.locator(".toast");

test.describe("instant, and put back when the server says no", () => {
  desktopOnly();

  test("Apply, Undo and Move back show at once, and glide back with a calm toast when their save fails", async ({ page, context }) => {
    const api = await mockApi(page);
    await signUp(page);
    const yours = page.getByRole("tab", { name: "Yours" });
    const applied = page.getByRole("tab", { name: "Applied" });
    const analyst = card(page, "Junior Data Analyst");

    // Apply: the card is gone before the server answers; when it says no, the card comes back and the toast says why
    api.failNext("apply", 1500);
    const popup = context.waitForEvent("page");
    await analyst.getByRole("link", { name: /Apply/ }).click();
    await (await popup).close();
    await expect(analyst).toHaveCount(0);
    await expect(applied).toHaveText("Applied, 1 job");
    await expect(toast(page)).toContainText("Saved to Applied.");
    await expect(toast(page)).toHaveText("That job is no longer open.");
    await expect(analyst).toHaveCount(1);
    await expect(applied).toHaveText("Applied");
    await expect(yours).toHaveText(`Yours, ${SHORTLIST.length} jobs`);
    await expect(page.locator("article.job h3")).toHaveText(SHORTLIST.map((j) => j.title)); // in its old place

    // Undo: back at once; when its save fails, the job returns to Applied
    const opened = context.waitForEvent("page");
    await analyst.getByRole("link", { name: /Apply/ }).click();
    await (await opened).close();
    await expect(analyst).toHaveCount(0);
    api.failNext("unapply", 1500);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(analyst).toHaveCount(1);
    await expect(toast(page)).toHaveText("That job is no longer open.");
    await expect(analyst).toHaveCount(0);
    await expect(applied).toHaveText("Applied, 1 job");

    // Move back: out of Applied at once; when its save fails, it's back in Applied
    await applied.click();
    await expect(analyst).toHaveCount(1);
    api.failNext("unapply", 1500);
    await analyst.getByRole("button", { name: /Move back/ }).click();
    await expect(analyst).toHaveCount(0);
    await expect(toast(page)).toHaveText("Moved back to your jobs.");
    await expect(toast(page)).toHaveText("That job is no longer open.");
    await expect(analyst).toHaveCount(1);
    await expect(analyst.locator(".mc[data-c=done]:visible")).toHaveText(/^Applied \d{1,2} [A-Z][a-z]{2}$/);
    await expect(applied).toHaveText("Applied, 1 job");

    // And when it goes through, it stays
    await analyst.getByRole("button", { name: /Move back/ }).click();
    await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();
    await expect.poll(() => api.applied.size).toBe(0);
    await page.waitForTimeout(600);
    await expect(analyst).toHaveCount(0);
  });

  test("a profile save opens Jobs at once and returns to its edits if it fails; so does a new profile", async ({ page }) => {
    const api = await mockApi(page);
    await page.goto("/#profile");
    await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
    await page.getByLabel("Roles").fill("Software Engineer");
    await page.keyboard.press("Enter");
    await page.getByRole("radio", { name: "Mid" }).click();

    // A new profile: straight to Jobs while it saves; when the save fails, back to the draft with the reason
    api.failNext("confirm", 1500);
    await page.getByRole("button", { name: "Create my profile" }).click();
    await signIn(page);
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.locator(".scan[data-state=busy]")).toBeVisible();
    await expect(toast(page)).toHaveText("We couldn’t save your profile. Try again in a moment.");
    await expect(page).toHaveURL(/#profile$/);
    await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
    await expect(page.locator(".tag")).toHaveText(["Software Engineer"]); // the basics open again, as they were
    await expect(page.getByRole("radio", { name: "Mid" })).toHaveAttribute("aria-checked", "true");
    expect(api.confirms).toEqual([]);
    expect(api.streams).toBe(0); // no run to follow
    await page.getByRole("button", { name: "Create my profile" }).click();
    await expect(page.locator(".scan[data-state=done]")).toBeVisible({ timeout: 30_000 });

    // A role change and a level change, saved: straight to Jobs; when the save fails, back to the edits to save again
    await menu(page, "Your profile");
    await page.getByRole("button", { name: "Add a role" }).click();
    await page.getByLabel("Roles").fill("Data Analyst");
    await page.keyboard.press("Enter");
    await page.getByRole("radio", { name: "Senior" }).click();
    api.failNext("confirm", 1500);
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.locator(".scan[data-state=busy]")).toBeVisible();
    await expect(toast(page)).toHaveText("We couldn’t save your profile. Try again in a moment.");
    await expect(page).toHaveURL(/#profile$/);
    await expect(page.locator(".tag")).toHaveText(["Software Engineer", "Data Analyst"]);
    await expect(page.getByRole("radio", { name: "Senior" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".fbar")).toContainText("You have unsaved changes");
    expect(api.confirms).toHaveLength(1);

    // Edits made back on the profile while a save is on its way survive its failure, as unsaved changes
    api.failNext("confirm", 1500);
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await menu(page, "Your profile");
    await page.getByRole("radio", { name: "Entry" }).click();
    await expect(toast(page)).toHaveText("We couldn’t save your profile. Try again in a moment.");
    await expect(page.getByRole("radio", { name: "Entry" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".fbar")).toContainText("You have unsaved changes");
  });

  test("live scoring carries on after a dropped connection, and a failed run says so calmly", async ({ page }) => {
    const api = await mockApi(page, 2, 0, { first: 3 });
    await page.goto("/#profile");
    await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
    await page.getByLabel("Roles").fill("Software Engineer");
    await page.keyboard.press("Enter");
    api.failNext("stream-drop");
    await page.getByRole("button", { name: "Create my profile" }).click();
    await signIn(page);
    await expect(page.locator("article.job.arrive").first()).toBeVisible();
    await expect(page.locator(".scan").getByRole("status")).toHaveText(
      `Your shortlist is ready, best match first. ${SHORTLIST.length} in Yours.`,
      { timeout: 30_000 },
    );
    expect(api.streams).toBe(2); // opened again after the drop
    await expect(page.locator("article.job h3")).toHaveText(SHORTLIST.map((j) => j.title)); // each once, best first
    await expect(page.locator(".scan")).toHaveCount(0, { timeout: 10_000 });

    // A run that fails: the status card goes, the toast explains, and the matches saved so far stay
    await menu(page, "Your profile");
    await page.getByRole("radio", { name: "Senior" }).click();
    api.failNext("stream-failed");
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await expect(page.locator(".scan[data-state=busy]")).toBeVisible();
    await expect(toast(page)).toHaveText("We couldn’t finish scoring your jobs. Save your profile again to try once more.", {
      timeout: 30_000,
    });
    await expect(page.locator(".scan")).toHaveCount(0);
    await expect(page.locator("article.job h3")).toHaveText(SHORTLIST.map((j) => j.title));
  });

  test("a page opened mid-run picks the run up from the stream", async ({ page }) => {
    const api = await mockApi(page, 2, 0, { first: 3, stepMs: 700 });
    await signUp(page);
    await menu(page, "Your profile");
    await page.getByRole("radio", { name: "Senior" }).click();
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await expect.poll(() => api.step).toBeGreaterThan(1);
    await page.goto("/#jobs");
    await expect(page.locator(".scan[data-state=busy]")).toBeVisible();
    await expect(page.locator(".scan").getByRole("status")).toContainText("Your shortlist is ready", { timeout: 30_000 });
    await expect(page.locator("article.job h3")).toHaveText(SHORTLIST.map((j) => j.title));
    await expect(page.locator("article.job.arrive")).toHaveCount(0); // the cards it already showed don't flash again
  });
});

test.describe("layout", () => {
  desktopOnly();
  for (const width of [320, 360, 390, 768, 1280]) {
    test(`fits ${width}px wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);
      for (const view of ["jobs", "how", "profile", "privacy"]) {
        await page.goto(`/#${view}`);
        await page.waitForTimeout(2600);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${view} scrolls sideways`).toBeLessThanOrEqual(0);
        const header = await page.locator(".top").boundingBox();
        expect(header!.height, `${view} header wraps`).toBeLessThan(80);
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${view}-${width}.png`, fullPage: true });
      }
      // Rows stay compact however messy the job: at most 170px tall on wider screens, 230px on phones
      await page.goto("/#jobs");
      await expect(page.locator("article.job")).toHaveCount(JOBS.length);
      const heights = await page.locator("article.job").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      expect(Math.max(...heights), "tallest row").toBeLessThanOrEqual(width > 600 ? 170 : 230);
      if (width <= 360) {
        // Phones: the facts and Apply take the row's full width, under the score, from its left edge
        await page.goto("/#jobs");
        const apply = await page.locator("article.job .apply").first().boundingBox();
        const score = await page.locator("article.job .tease").first().boundingBox();
        const meta = await page.locator("article.job .meta").first().boundingBox();
        expect(Math.abs(apply!.x - score!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(meta!.x - score!.x)).toBeLessThanOrEqual(1);
        expect(apply!.y).toBeGreaterThan(meta!.y + meta!.height);
      }
    });
  }
});

test.describe("score rings", () => {
  desktopOnly();

  test("a ring sweeps the first time it comes into view, then shows its full score at once", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 }); // the last match starts below the fold
    await mockApi(page);
    await signUp(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const last = SHORTLIST.at(-1)!;
    const ring = card(page, last.title).locator(".ring");
    const isStill = async () => {
      await expect(ring).toBeVisible();
      expect(await ring.getAttribute("class"), "shown full at once, not swept again").toBe("ring sweep instant");
      expect(await ring.locator(".num").textContent()).toBe(String(last.score));
    };

    // Not seen yet: empty. In view: the arc sweeps and the number counts up, then it's still.
    await expect(ring).toHaveClass("ring");
    await ring.scrollIntoViewIfNeeded();
    await expect(ring).toHaveClass("ring sweep");
    await expect(ring.locator(".num")).toHaveText(String(last.score));
    await expect(ring).toHaveClass("ring sweep instant");

    // Scrolled away and back, and after a tab switch: full from the first frame.
    await page.evaluate(() => window.scrollTo(0, 0));
    await ring.scrollIntoViewIfNeeded();
    await isStill();
    await page.getByRole("tab", { name: "Applied" }).click();
    await page.getByRole("tab", { name: "Yours" }).click();
    await ring.scrollIntoViewIfNeeded();
    await isStill();
  });
});
