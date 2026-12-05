import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { LOGO_HOST, mockApi } from "./mockApi";

// The visitor feed with nothing but messy jobs: the prototype's two and 20 real ones taken from the database as the API
// sends them (fixtures/messy-jobs.json: the longest titles and employer names, jobs in many places, no place, long
// hourly pay, and jobs with nothing but a title and employer). Every row must stay compact and nothing may scroll
// sideways. SHOTS_DIR=<folder> saves a screenshot at each width.

const FIXTURES = new URL("./fixtures/", import.meta.url);
const MESSY: { jobId: string; title: string }[] = JSON.parse(readFileSync(new URL("messy-jobs.json", FIXTURES), "utf8"));

test.describe("messy data", () => {
  test.use({ reducedMotion: "reduce" }); // every card at once, so the screenshot shows them all
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "each width is set below"));
  for (const width of [320, 390, 1280]) {
    test(`rows stay compact at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);
      await page.context().route(`${LOGO_HOST}/real/**`, (route) =>
        route.fulfill({
          contentType: "image/webp",
          body: readFileSync(new URL(`logos/${new URL(route.request().url()).pathname.split("/").pop()}`, FIXTURES)),
        }),
      );
      await page.route("**/api/v1/jobs?**", (route) => route.fulfill({ json: { jobs: MESSY, nextCursor: null, total: MESSY.length } }));
      await page.goto("/#jobs");
      await expect(page.locator("article.job")).toHaveCount(MESSY.length);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
      const limit = width > 600 ? 170 : 230;
      const heights = await page.locator("article.job").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      const tall = heights.map((height, i) => ({ title: MESSY[i]!.title, height })).filter(({ height }) => height > limit);
      expect(tall, `rows taller than ${limit}px`).toEqual([]);
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/messy-${width}.png`, fullPage: true });
    });
  }
});
