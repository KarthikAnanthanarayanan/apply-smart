import { serverEnv } from "./env";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const root = fileURLToPath(new URL("../..", import.meta.url));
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

// Against the real API, database and Gemini: needs migrations 0057 to 0059 applied.
test("a visitor browses, signs in, adds a resume, gets scored matches, clicks Apply and undoes, edits the profile, signs out and logs in again", async ({
  page,
}) => {
  await page.route("**/auth/v1/otp**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const nav = page.getByRole("navigation", { name: "Main" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
  await expect(page.locator("article.job").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /See your match score for/ }).first()).toBeVisible();

  await nav.getByRole("button", { name: "How it works" }).click();
  await expect(page.getByRole("heading", { name: "Only jobs worth your time" })).toBeVisible();
  await expect(page.locator(".stat b").first()).not.toHaveText("—");
  await nav.getByRole("button", { name: "Jobs" }).click();

  // The prompt is shorter on phones, so the box is found by its label, which every size shares.
  const searchBox = page.getByRole("searchbox", { name: /Search by role or company/ });
  await searchBox.fill("electrician");
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  await searchBox.fill("");

  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create profile" }).click();
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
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
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 3 * 60 * 1000 });
  await expect(page.getByText("jack-obrien.pdf")).toBeVisible();

  await page.getByRole("button", { name: "Find my matches" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 8 * 60 * 1000 });
  await expect(page.locator(".scan").getByRole("status")).toContainText(/Your shortlist is ready|Scoring finished/, {
    timeout: 8 * 60 * 1000,
  });

  if ((await page.locator("article.job").count()) === 0) await page.getByRole("tab", { name: "More roles" }).click();
  const firstTitle = (await page.locator("article.job h3").first().textContent())!;
  const firstId = (await page.locator("article.job").first().getAttribute("data-id"))!;
  // Apply opens the job's page in a new tab and moves the job to Applied.
  const applyFirst = async () => {
    const opened = page.context().waitForEvent("page");
    await page
      .locator("article.job")
      .first()
      .getByRole("link", { name: /^Apply/ })
      .click();
    await (await opened).close();
  };
  await applyFirst();
  const toast = page.getByRole("status").filter({ hasText: "Moved to Applied." });
  await expect(toast).toBeVisible();
  // By its id: other jobs can have the same title ("Electrician").
  await expect(page.locator(`article.job[data-id="${firstId}"]`)).toHaveCount(0);
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("article.job").first()).toHaveAttribute("data-id", firstId);
  await applyFirst();
  await page.getByRole("tab", { name: "Applied" }).click();
  const clicked = page.locator("article.job").first();
  await expect(clicked).toHaveAttribute("data-id", firstId);
  await expect(clicked.locator("h3")).toHaveText(firstTitle);
  await expect(clicked).toContainText(/Applied on \d{1,2} [A-Z][a-z]{2}/);
  await clicked.getByRole("button", { name: "Move back" }).click();
  await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Your profile" }).click();
  await expect(page.locator(".fbar")).toHaveCount(0);
  // A level other than the one read from the resume (an electrician who supervises may already be Lead).
  const level = page.getByRole("radiogroup", { name: "Level" });
  const lead = level.getByRole("radio", { name: "Lead" });
  await level.getByRole("radio", { name: (await lead.getAttribute("aria-checked")) === "true" ? "Senior" : "Lead" }).click();
  await page.getByRole("button", { name: "Save and rescore" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Your jobs have been rescored." })).toBeVisible();

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signed out." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();

  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Log in" }).click();
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByRole("button", { name: "Email me a code" }).click();
  await dialog.getByLabel("6-digit code").fill(await emailCode());
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Signed in as ${email}.` })).toBeVisible();
  // The rescore from the profile edit may still be going: it's picked up, and the headline settles once it's done.
  await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible({ timeout: 8 * 60 * 1000 });
});
