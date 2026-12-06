import { expect, test } from "@playwright/test";
import { NO_FILTERS, passesFilters, type Filters } from "../../../src/features/jobs/filters";
import { FEED, LOGO_HOST, mockApi } from "./mockApi";

// The job filters on the visitor feed (tests/e2e/mockApi.ts filters as the server does): open the panel, pick chips, the
// list, the tab counts and the button's badge follow; nothing matching shows the empty notice, and Clear brings every
// job back. No console errors on the way, besides the mock's deliberately broken logo.

const titles = (filters: Partial<Filters>) =>
  FEED.filter((j) => passesFilters(j as never, { ...NO_FILTERS, ...filters })).map((j) => j.title);

test.describe("job filters", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "each width is set below"));
  for (const width of [390, 1200]) {
    test(`narrow the list and clear again at ${width}px`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error" && !message.location().url.startsWith(`${LOGO_HOST}/broken/`)) errors.push(message.text());
      });
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);
      await page.goto("/#jobs");
      const cards = page.locator("article.job h3");
      await expect(cards).toHaveText(FEED.map((j) => j.title));

      const button = page.getByRole("button", { name: "Filters", exact: true });
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await button.click();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      const panel = page.getByRole("group", { name: "Filter jobs" });
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("group", { name: "Location" }).getByRole("button")).toHaveText([
        "NSW",
        "VIC",
        "QLD",
        "SA",
        "WA",
        "TAS",
        "ACT",
        "NT",
      ]);

      const chip = (name: string) => panel.getByRole("button", { name, exact: true });
      await chip("VIC").click();
      await chip("Internship").click();
      await expect(chip("VIC")).toHaveAttribute("aria-pressed", "true");
      await expect(chip("Internship")).toHaveAttribute("aria-pressed", "true");
      const picked = titles({ where: ["VIC"], type: ["internship"] });
      expect(picked).toEqual(["Data Engineering Intern"]);
      await expect(cards).toHaveText(picked);
      await expect(page.getByRole("tab", { name: /More roles/ })).toHaveText(`More roles, ${picked.length} job`);
      await expect(page.locator(".fbtn-n")).toHaveText("2");
      await expect(page.getByRole("button", { name: "Filters, 2 on" })).toBeVisible();
      await expect(page.locator("#filters [role=status]")).toHaveText(`${picked.length} job shown`);

      // Nothing in Victoria is casual, and no remote job is either.
      await chip("Internship").click();
      await chip("Casual").click();
      expect(titles({ where: ["VIC"], type: ["casual"] })).toEqual([]);
      await expect(page.getByRole("heading", { name: "Nothing matches those filters" })).toBeVisible();
      await expect(cards).toHaveCount(0);
      await expect(page.locator(".fbtn-n")).toHaveText("2");

      await page.locator(".notice").getByRole("button", { name: "Clear filters" }).click();
      await expect(cards).toHaveText(FEED.map((j) => j.title));
      await expect(page.locator(".fbtn-n")).toHaveCount(0);
      await expect(page.getByRole("tab", { name: /More roles/ })).toHaveText(`More roles, ${FEED.length} jobs`);
      await expect(button).toBeFocused();
      await expect(panel.getByRole("button", { name: "Clear filters" })).toHaveCount(0);

      // Escape closes the panel and gives focus back to its button.
      await chip("NSW").focus();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expect(button).toBeFocused();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }
});
