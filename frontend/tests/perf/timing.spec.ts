import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { FEED, mockApi, SHORTLIST } from "../e2e/mockApi";

// Budgets a user feels, measured in the browser on a 4x slower CPU: switching tabs and searching show their rows
// within 100ms (the next painted frame), and a first visit on slow 4G paints within 1.5s with no layout shift worth
// the name. Each test fails on a miss and prints what it measured.

const TAB_MS = 100;
const SEARCH_MS = 100;
const FCP_MS = 1500;
const CLS = 0.05;

async function slowCpu(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  return cdp;
}

// From the click to the frame after it's painted.
async function clickTime(page: Page, selector: string): Promise<number> {
  return page.evaluate(async (sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    const start = performance.now();
    el.click();
    await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    return performance.now() - start;
  }, selector);
}

// From a keystroke in the search box to the filtered rows' frame.
async function typeTime(page: Page, text: string): Promise<number> {
  return page.evaluate(async (value) => {
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const start = performance.now();
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    return performance.now() - start;
  }, text);
}

const rows = (page: Page) => page.locator("#tab-panel article.job");
const tab = (id: string) => `.tabs [data-tab="${id}"]`;

test("a first visit on slow 4G paints quickly and doesn't shift", async ({ page }) => {
  const cdp = await slowCpu(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await page.addInitScript(() => {
    (window as unknown as { cls: number }).cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[])
        if (!entry.hadRecentInput) (window as unknown as { cls: number }).cls += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  const loaded: string[] = [];
  page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
  await page.goto("/");
  await expect(rows(page).first()).toBeVisible();
  // A visitor's first screen loads neither the sign-in client nor the other pages, and asks for the feed once.
  expect(loaded.filter((path) => /\/assets\/(supabase|ProfilePage|AddProfilePage|HowPage|PrivacyPage)-/.test(path))).toEqual([]);
  expect(loaded.filter((path) => path === "/api/v1/jobs")).toHaveLength(1);
  await page.mouse.wheel(0, 2400); // rows further down arrive, their logos load
  await page.waitForTimeout(3000);
  const { fcp, cls } = await page.evaluate(() => ({
    fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? Infinity,
    cls: (window as unknown as { cls: number }).cls,
  }));
  console.log(`first visit, slow 4G and 4x CPU: FCP ${Math.round(fcp)} ms, CLS ${cls.toFixed(3)}`);
  expect(fcp, "first contentful paint (ms)").toBeLessThan(FCP_MS);
  expect(cls, "cumulative layout shift").toBeLessThan(CLS);
});

test("a visitor's tabs and search answer within a frame", async ({ page }) => {
  await page.goto("/");
  await expect(rows(page)).toHaveCount(30); // the first page: 30 rows
  await page.waitForTimeout(1500); // the other tabs load in the background
  await slowCpu(page);
  const times: Record<string, number> = {};
  for (const id of ["yours", "clicked", "more"]) {
    times[id] = await clickTime(page, tab(id));
    if (id === "more") await expect(rows(page)).toHaveCount(30, { timeout: 1 });
  }
  times.search = await typeTime(page, "nurse");
  const nurses = await rows(page).count();
  expect(nurses).toBeGreaterThan(0);
  expect(nurses).toBeLessThan(30);
  console.log(
    `visitor, 4x CPU: ${Object.entries(times)
      .map(([k, v]) => `${k} ${Math.round(v)} ms`)
      .join(", ")}`,
  );
  for (const id of ["yours", "clicked", "more"]) expect(times[id], `switching to ${id} (ms)`).toBeLessThan(TAB_MS);
  expect(times.search, "search (ms)").toBeLessThan(SEARCH_MS);
});

test("a signed-in user's tabs answer within a frame, from lists already in memory", async ({ page }) => {
  await mockApi(page, 20); // the user's API and sign-in, mocked in the page
  await page.goto("/#profile");
  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  await page.getByLabel("Roles").fill("Software Engineer");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Continue with Google" }).click();
  await expect(rows(page)).toHaveCount(SHORTLIST.length, { timeout: 30_000 }); // released one at a time as scored
  await expect(page.locator(".scan")).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(1000);
  await slowCpu(page);
  const times: Record<string, number> = {};
  for (const id of ["more", "clicked", "yours"]) {
    times[id] = await clickTime(page, tab(id));
    if (id !== "clicked") await expect(rows(page)).not.toHaveCount(0, { timeout: 1 });
  }
  expect(await rows(page).count()).toBe(SHORTLIST.length);
  times.search = await typeTime(page, "engineer");
  console.log(
    `signed in, 4x CPU: ${Object.entries(times)
      .map(([k, v]) => `${k} ${Math.round(v)} ms`)
      .join(", ")}`,
  );
  for (const id of ["more", "clicked", "yours"]) expect(times[id], `switching to ${id} (ms)`).toBeLessThan(TAB_MS);
  expect(times.search, "search (ms)").toBeLessThan(SEARCH_MS);
  expect(FEED.length).toBeGreaterThan(SHORTLIST.length);
});
