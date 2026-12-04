import { expect, test, type Page, type Route } from "@playwright/test";
import { baseURL } from "./env";
import { JOBS, mockApi, SHORTLIST } from "./mockApi";

// Every control and page change against the mocked API (e2e/mockApi.ts), so it runs without the database or Gemini.
// SHOTS_DIR, if set, saves each page at 360, 768 and 1280px wide.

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

test.describe("click-through", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "one pass is enough; layout widths are checked below"));

  test("a visitor browses, clicks Apply, moves pages both ways and reads the policy", async ({ page, context }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
    await expect(page).toHaveTitle("Jobs · Apply Smart");
    await expect(page.getByRole("tab", { name: "More roles" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel").getByRole("heading", { level: 2 })).toHaveText("More roles");

    // Tags: type in blue, mode in teal, the date green when fresh and grey when not; a null value has no tag
    const grad = card(page, "2028 Technology Graduate Program");
    await expect(grad.locator('.mc[data-c="blue"]')).toHaveText("Graduate program");
    await expect(grad.locator('.mc[data-c="teal"]')).toHaveText("Hybrid");
    await expect(grad.locator('.mc[data-c="green"]')).toHaveText("Posted 1 day ago");
    await card(page, "Management Accountant").scrollIntoViewIfNeeded();
    await expect(card(page, "Management Accountant").locator('.mc[data-c="slate"]')).toHaveText("Posted 34 days ago");
    await card(page, "Commercial Electrician").scrollIntoViewIfNeeded();
    await expect(card(page, "Commercial Electrician").locator(".mc")).toHaveText(["On-site"]);
    await card(page, "Registered Nurse, Surgical").scrollIntoViewIfNeeded();
    await expect(card(page, "Registered Nurse, Surgical").locator(".mc")).toHaveText(["Full-time", "Posted 2 days ago"]);
    await page.evaluate(() => window.scrollTo(0, 0));

    // Search filters by keyword
    await page.getByPlaceholder("What’s your dream role?").fill("intern");
    await expect(page.locator("article.job")).toHaveCount(3); // Internal Engineering too: a keyword match
    await page.getByPlaceholder("What’s your dream role?").fill("zzz");
    await expect(page.getByRole("heading", { name: "Nothing matches that search" })).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(page.locator("article.job")).toHaveCount(JOBS.length);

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
    await expect(page.getByRole("status")).toContainText("Moved to Applied.");
    await expect(card(page, "Data Engineering Intern")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(1);
    await card(page, "Data Engineering Intern").getByRole("link", { name: /Apply/ }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(0);
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(card(page, "Data Engineering Intern").getByText(/^Applied on /)).toBeVisible();
    await page.reload();
    await page.getByRole("tab", { name: "Applied" }).click();
    await expect(card(page, "Data Engineering Intern")).toHaveCount(1); // kept on the device
    await card(page, "Data Engineering Intern").getByRole("button", { name: "Move back" }).click();
    await expect(page.getByRole("status")).toContainText("Moved back to your jobs.");
    await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();

    // Pages, both ways: header, buttons, browser Back and Forward
    await nav(page).getByRole("button", { name: "How it works" }).click();
    await expect(page).toHaveURL(/#how$/);
    await expect(page.getByRole("heading", { name: "Only jobs worth your time" })).toBeVisible();
    await expect(page).toHaveTitle("How it works · Apply Smart");
    await expect(page.locator(".stat b").first()).toHaveText("14,774");
    await expect(page.getByText("1,132 employer career sites, checked every night.")).toBeVisible();
    await expect(page.getByText("AI rates each one out of 100 and flags any dealbreakers.")).toBeVisible();
    await expect(nav(page).getByRole("button", { name: "How it works" })).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Only jobs worth your time" })).toBeVisible();
    await nav(page).getByRole("button", { name: "Jobs" }).click();
    await page.getByRole("button", { name: "How it works" }).last().click();
    await expect(page).toHaveURL(/#how$/);
    await page.getByRole("link", { name: "Apply Smart, go to Jobs" }).click();
    await expect(page).toHaveURL(/#jobs$/);

    // Privacy: footer link, contents links, placeholders, back to jobs; no hero
    await page.getByRole("link", { name: "Privacy Policy" }).click();
    await expect(page).toHaveURL(/#privacy$/);
    await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
    await expect(page).toHaveTitle("Privacy Policy · Apply Smart");
    await expect(page.locator(".fill")).toHaveText(["[legal name and ABN]", "[privacy email]", "[privacy email]"]);
    await expect(page.getByText("To score jobs against your profile and flag requirements you may not meet.")).toBeVisible();
    await expect(page.locator(".hero")).toBeHidden();
    await page.getByRole("button", { name: "Contact and complaints" }).click();
    await expect(page.getByRole("heading", { name: "Contact and complaints" })).toBeFocused();
    await page.getByRole("link", { name: "Back to jobs" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await page.goto("/#privacy");
    await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
  });

  test("a visitor fills in the basics, signs in, watches matches arrive, edits the profile, uploads a resume, signs out and logs in again", async ({
    page,
    context,
  }) => {
    const api = await mockApi(page, 2);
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
    await expect(page).toHaveTitle("Add your profile · Apply Smart");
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
    await expect(page.locator(".scan-num")).toHaveText(new RegExp(`^\\d+ of ${SHORTLIST.length}$`));
    await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");
    expect(api.confirms[0]).toMatchObject({
      wanted_roles: ["Software Engineer"],
      level: "mid",
      education: ["Bachelor of Computer Science, UNSW (2027)"],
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
    // Yours: every graded job, best first, blockers in red after the tags
    await expect(page.locator("article.job")).toHaveCount(SHORTLIST.length);
    await expect(card(page, "2028 Technology Graduate Program").getByRole("img", { name: "Match score 91 out of 100" })).toBeVisible();
    await expect(card(page, "2028 Technology Graduate Program").locator('.mc[data-c="block"]')).toHaveCount(0);
    await expect(card(page, "Data Engineering Intern").locator(".mc").last()).toHaveText("Dealbreaker: 2028 grads only");
    await expect(card(page, "Data Engineering Intern").locator(".mc").last()).toHaveAttribute("data-c", "block");
    // More roles: the jobs not graded, newest first, with no score
    await page.getByRole("tab", { name: "More roles" }).click();
    await expect(page.locator("article.job")).toHaveCount(JOBS.length - SHORTLIST.length);
    await expect(page.locator("article.job h3")).toHaveText([
      "Registered Nurse, Surgical",
      "IT Support Analyst",
      "Management Accountant",
      "Commercial Electrician",
    ]);
    await expect(page.getByRole("img", { name: /Match score/ })).toHaveCount(0);
    await expect(page.locator('.mc[data-c="block"]')).toHaveCount(0);

    // Apply on a match: saved to applied_at, Undo clears it
    await page.getByRole("tab", { name: "Yours" }).click();
    const popup = context.waitForEvent("page");
    await card(page, "Junior Data Analyst").getByRole("link", { name: /Apply/ }).click();
    await popup;
    await expect(card(page, "Junior Data Analyst")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, "Junior Data Analyst")).toHaveCount(1);
    await expect.poll(() => api.appliedCalls).toEqual([`POST ${JOBS[5]!.jobId}`, `DELETE ${JOBS[5]!.jobId}`]);

    // How it works counts the user's matches
    await nav(page).getByRole("button", { name: "How it works" }).click();
    await expect(page.getByText("scored for you")).toBeVisible();

    // Profile: avatar, name, a section for each part; the save bar only once something changed
    await menu(page, "Your profile");
    await expect(page.getByRole("heading", { name: "Liam Nguyen" })).toBeVisible();
    await expect(page).toHaveTitle("Your profile · Apply Smart");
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
    await page.getByRole("button", { name: "Add project" }).click();
    await page.getByPlaceholder("Describe the project").fill("BusTime Bot: a Discord bot for Sydney bus arrivals.");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Save and rescore" }).click();
    await expect(page.getByRole("status")).toContainText("Saved. Your jobs have been rescored.");
    await expect(page.locator(".fbar")).toHaveCount(0);
    expect(api.confirms[1]).toMatchObject({
      experience: [
        {
          title: "Casual Crew Member",
          company: "Boost Juice",
          start: "Mar 2023",
          end: "Nov 2025",
          highlights: ["Served 200+ customers a shift", "Trained 5 new starters"],
        },
      ],
      projects: [{ name: "BusTime Bot", description: "BusTime Bot: a Discord bot for Sydney bus arrivals." }],
    });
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
    await page.keyboard.press("Escape");
    await expect(parsing).toBeVisible(); // can't be closed while reading
    await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 15_000 });
    await expect(page.getByPlaceholder("Institution")).toHaveValue("University of New South Wales");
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
    await expect(dialog.getByRole("heading", { name: "Sign in" })).toBeVisible();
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
    expect(api.confirms[0]).toMatchObject({ wanted_roles: ["Software Engineer"], level: "senior", education: ["UNSW"] });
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
    await nav(page).getByRole("button", { name: "How it works" }).click();
    await expect(page.getByRole("heading", { name: "Only jobs worth your time" })).toBeVisible();
    await context.close();
  });
});

test.describe("layout", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "sets its own widths"));
  for (const width of [320, 360, 768, 1280]) {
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
      if (width <= 360) {
        // Phones: Apply sits under the row's text, on the same left edge
        await page.goto("/#jobs");
        const apply = await page.locator("article.job .apply").first().boundingBox();
        const title = await page.locator("article.job h3").first().boundingBox();
        expect(Math.abs(apply!.x - title!.x)).toBeLessThanOrEqual(1);
        expect(apply!.y).toBeGreaterThan(title!.y + title!.height);
      }
    });
  }
});
