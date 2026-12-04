import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./mockApi";

// Every page and state, a visitor's and a signed-in user's, checked by axe against WCAG 2.2 AA and its best practices,
// on a phone and a laptop, against the mocked API.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa", "best-practice"];
const WIDTHS = [390, 1280];

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

// Waits for the intros and the cards sliding in: text caught mid-fade would fail the contrast check. Endless loops
// and the header's scroll-linked line (it runs on the scroll position, not on time) don't count.
async function settle(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== "running" || !(a.timeline instanceof DocumentTimeline) || a.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
}

async function expectNoViolations(page: Page, state: string) {
  await settle(page);
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  expect(found, state).toEqual([]);
}

async function signIn(page: Page) {
  await page.getByRole("dialog").getByRole("button", { name: "Continue with Google" }).click();
}

test.describe("accessibility", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "sets its own widths"));

  for (const width of WIDTHS) {
    test(`a visitor's pages have no axe violations at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);

      await page.goto("/#jobs");
      await expect(page.locator("article.job").first()).toBeVisible();
      await expectNoViolations(page, "Jobs, More roles");
      await page.getByRole("tab", { name: "Yours" }).click();
      await expectNoViolations(page, "Jobs, Yours");
      await page.getByRole("tab", { name: "More roles" }).click();
      await page.locator("article.job").first().getByRole("link", { name: /Apply/ }).click();
      await page.getByRole("tab", { name: "Applied" }).click();
      await expect(page.locator("article.job")).toHaveCount(1);
      await expectNoViolations(page, "Jobs, Applied");

      await page.goto("/#how");
      await expectNoViolations(page, "How it works");

      await page.goto("/#profile");
      await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
      await expectNoViolations(page, "Add your profile, with the basics");
      await page.getByRole("button", { name: "Profile", exact: true }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expectNoViolations(page, "the account menu, signed out");
      await page.getByRole("menuitem", { name: "Log in" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectNoViolations(page, "the sign-in dialog");
      // Microsoft sends them back because their university hasn't approved the app: sign-in opens again, saying so.
      await page.route("**/auth/v1/authorize**", (route) => {
        const back = new URL(new URL(route.request().url()).searchParams.get("redirect_to")!);
        back.search = "?error=access_denied&error_description=AADSTS90094%3A+Need+admin+approval";
        return route.fulfill({ status: 302, headers: { location: back.toString() } });
      });
      await page.getByRole("dialog").getByRole("button", { name: "Continue with Microsoft" }).click();
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText("has to approve Apply Smart");
      await expectNoViolations(page, "the sign-in dialog, after a university blocked Microsoft");
      await page.keyboard.press("Escape");

      await page.goto("/#privacy");
      await expectNoViolations(page, "Privacy Policy");
    });

    test(`a signed-in user's pages have no axe violations at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page, 2);
      await page.goto("/#profile");
      await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
      await page.getByLabel("Roles").fill("Software Engineer");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Create my profile" }).click();
      await signIn(page);

      // While scoring, cards keep sliding in; with reduced motion they're still, so their colours can be checked.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.locator(".scan[data-state=busy] .scan-num")).toBeVisible();
      await expectNoViolations(page, "Jobs, scoring");
      await expect(page.locator(".scan[data-state=done]")).toBeVisible({ timeout: 30_000 });
      await expectNoViolations(page, "Jobs, scoring finished");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect(page.locator(".scan")).toHaveCount(0, { timeout: 10_000 });
      await expectNoViolations(page, "Jobs, Yours");

      await page.getByRole("tab", { name: "More roles" }).click();
      await expect(page.locator("article.job").first()).toBeVisible();
      await expectNoViolations(page, "Jobs, More roles");
      await page.getByRole("tab", { name: "Yours" }).click();
      await page.locator("article.job").first().getByRole("link", { name: /Apply/ }).click();
      await expect(page.locator(".toast")).toBeVisible();
      await expectNoViolations(page, "Jobs, with the Apply toast");
      await page.getByRole("tab", { name: "Applied" }).click();
      await expect(page.locator("article.job")).toHaveCount(1);
      await expectNoViolations(page, "Jobs, Applied");

      await nav(page).getByRole("button", { name: "How it works" }).click();
      await expect(page.getByText("scored for you")).toBeVisible();
      await expectNoViolations(page, "How it works");

      await page.getByRole("button", { name: /Account menu/ }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expectNoViolations(page, "the account menu, signed in");
      await page.getByRole("menuitem", { name: "Your profile" }).click();
      await expect(page.getByRole("heading", { name: "Liam Nguyen" })).toBeVisible();
      await expectNoViolations(page, "Your profile");
      await page.getByRole("radio", { name: "Senior" }).click();
      await expect(page.locator(".fbar")).toBeVisible();
      await expectNoViolations(page, "Your profile, with the save bar");
      await page.getByRole("button", { name: "Discard" }).click();

      await page.getByRole("link", { name: "Privacy Policy" }).click();
      await expect(page.getByRole("heading", { name: "Privacy Policy", level: 1 })).toBeVisible();
      await expectNoViolations(page, "Privacy Policy");
    });
  }
});
