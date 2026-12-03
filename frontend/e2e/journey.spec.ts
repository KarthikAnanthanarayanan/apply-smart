import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parse } from "dotenv";

const root = fileURLToPath(new URL("../..", import.meta.url));
const serverEnv = parse(readFileSync(`${root}server/.env`));
const admin: SupabaseClient = createClient(serverEnv.SUPABASE_URL!, serverEnv.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
let email = "";
let userId: string | null = null;

async function resumePdf(page: Page): Promise<Buffer> {
  const text = readFileSync(`${root}server/src/test-resumes/personas/electrician.txt`, "utf8");
  const writer = await page.context().newPage();
  await writer.setContent(`<pre style="font: 12px/1.4 sans-serif; white-space: pre-wrap"></pre>`);
  await writer.locator("pre").evaluate((el, value) => (el.textContent = value), text);
  const pdf = await writer.pdf({ format: "A4" });
  await writer.close();
  return pdf;
}

async function emailCode(): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw error;
  return data.properties.email_otp;
}

test.beforeAll(async ({}, testInfo) => {
  email = `e2e-journey-${testInfo.project.name}-${Date.now()}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw error;
  userId = data.user.id;
});

test.afterAll(async () => {
  if (!userId) return;
  const resumes = admin.storage.from("resumes");
  const { data: files, error: listError } = await resumes.list(userId, { limit: 1000 });
  if (listError) throw listError;
  if (files.length > 0) {
    const { error: removeError } = await resumes.remove(files.map((file) => `${userId}/${file.name}`));
    if (removeError) throw removeError;
  }
  const { error } = await admin.auth.admin.deleteUser(userId);
  userId = null;
  if (error && !/not.?found/i.test(error.message)) throw error;
});

test("a visitor browses, signs in, adds a resume, gets scored matches, applies and undoes, edits the profile and deletes the account", async ({
  page,
}) => {
  await page.route("**/auth/v1/otp**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "All we need is your resume." })).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Jobs" }).click();
  await expect(page.getByRole("heading", { name: "Your next climb starts here." })).toBeVisible();
  await expect(page.getByText("Roles from the corners of the web, not just the crowded job boards.")).toBeVisible();
  await expect(page.locator("article.lp-job").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /See your match score for/ }).first()).toBeVisible();

  await expect(page.locator("#lp-engine")).toHaveAttribute("aria-hidden", "true");
  await page.getByRole("button", { name: "How it works" }).click();
  await expect(page.locator("#lp-engine")).toContainText("jobs read overnight");
  await expect(page.locator("#lp-engine")).not.toContainText("—");
  await page.getByRole("button", { name: "How it works" }).click();

  await page.locator("#lp-q").fill("electrician");
  await page.locator("#lp-q").press("Enter");
  await expect(page.locator("article.lp-job").first()).toContainText(/electrician/i);
  await page.locator("#lp-q").fill("");
  await expect(page.getByRole("status").filter({ hasText: /then the newest of/ })).toHaveCount(1);

  await page.getByRole("button", { name: "Add your resume" }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Add your resume to unlock your scores and reasons." })).toBeVisible();

  const pdf = await resumePdf(page);
  await page.locator('input[type="file"]').first().setInputFiles({ name: "jack-obrien.pdf", mimeType: "application/pdf", buffer: pdf });

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByRole("button", { name: "Email me a code" }).click();
  await expect(dialog.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await dialog.getByLabel("6-digit code").fill(await emailCode());
  await dialog.getByRole("button", { name: "Sign in" }).click();

  await expect(dialog.getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  await expect(page.getByText("We filled this in from your resume.")).toBeVisible({ timeout: 3 * 60 * 1000 });
  await expect(page.getByRole("region", { name: "Confirm your profile" })).toBeVisible();
  await expect(page.locator("#pr-state")).toHaveValue("Queensland");

  await page.getByRole("button", { name: "Find my matches" }).click();
  await expect(page.locator(".lp-live")).toBeVisible();
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 8 * 60 * 1000 });
  await expect(page.locator(".lp-fit, .lp-chk").first()).toBeVisible();
  await expect(page.locator(".lp-live")).toBeHidden({ timeout: 8 * 60 * 1000 });

  const tabs = page.getByRole("tablist", { name: "Your roles" });
  await expect(tabs.getByRole("tab", { name: /^Your matches \(\d+\)$/ })).toHaveAttribute("aria-selected", "true");
  await expect(tabs.getByRole("tab", { name: "Applied (0)" })).toBeVisible();
  const toast = page.getByRole("status").filter({ hasText: "Moved to Applied · Undo" });
  const firstTitle = (await page.locator("article.lp-job h3").first().textContent())!;
  const applyFirst = async () => {
    const opened = page.context().waitForEvent("page");
    await page
      .locator("article.lp-job")
      .first()
      .getByRole("link", { name: /^Apply/ })
      .click();
    await (await opened).close();
  };

  await applyFirst();
  await expect(toast).toBeVisible();
  await expect(page.locator("article.lp-job h3", { hasText: firstTitle })).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Applied (1)" })).toBeVisible();
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("article.lp-job h3").first()).toHaveText(firstTitle);
  await expect(tabs.getByRole("tab", { name: "Applied (0)" })).toBeVisible();

  await applyFirst();
  await expect(tabs.getByRole("tab", { name: "Applied (1)" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Applied (1)" }).click();
  const appliedCard = page.locator("article.lp-job").first();
  await expect(appliedCard.locator("h3")).toHaveText(firstTitle);
  await expect(appliedCard).toContainText(/Applied on \d{1,2} [A-Z][a-z]{2}/);
  await expect(appliedCard.getByRole("img", { name: /Match score \d+ out of 100/ })).toBeVisible();
  await appliedCard.getByRole("button", { name: /Not applied\? Move back/ }).click();
  await expect(page.getByRole("heading", { name: "Nothing applied yet" })).toBeVisible();
  await tabs.getByRole("tab", { name: /^Your matches/ }).click();
  await expect(page.locator("article.lp-job h3").first()).toHaveText(firstTitle);
  await applyFirst();
  await expect(tabs.getByRole("tab", { name: "Applied (1)" })).toBeVisible();

  await page.getByRole("button", { name: "Your profile" }).click();
  await expect(page.getByText("All changes saved. Your feed is up to date.")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Level" }).getByRole("radio").first().click();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toBeVisible();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save and rescore" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Your feed has been rescored." })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Jobs" }).click();
  await expect(tabs.getByRole("tab", { name: "Applied (1)" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Applied (1)" }).click();
  await expect(page.locator("article.lp-job h3").first()).toHaveText(firstTitle);
  await tabs.getByRole("tab", { name: /^Your matches/ }).click();
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 8 * 60 * 1000 });
  await page.getByRole("button", { name: "Your profile" }).click();

  await page.getByRole("button", { name: "Delete my account and start over" }).click();
  await expect(page.getByRole("button", { name: "Keep my account" })).toBeFocused();
  await page.getByRole("button", { name: "Delete and start over" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your account and data were deleted." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All we need is your resume." })).toBeVisible();

  const { data } = await admin.auth.admin.getUserById(userId!);
  expect(data.user).toBeNull();
});
