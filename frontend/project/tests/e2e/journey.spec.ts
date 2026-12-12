import { test, expect, type Page } from "@playwright/test";
import { admin, signInAs } from "./session";

// A made-up resume for the tests to upload and parse.
const RESUME_TEXT = `Jack O'Brien
A-Grade Electrician | Ipswich QLD | 0400 555 303 | jack.obrien.sparky@example.com

SUMMARY
Licensed electrician (QLD Electrical Licence 123456) with 8 years in commercial and industrial work since finishing my apprenticeship. Looking for a leading hand or senior electrician role in Brisbane's west.

EXPERIENCE
Electrician / Leading Hand, Stowe Australia, Brisbane (2021 - present)
- Lead a crew of 4 on commercial fit-outs up to $3M, including the Springfield Central office tower
- Install and test switchboards, LV distribution and emergency lighting to AS/NZS 3000
- Mentor 2 apprentices through their Cert III
Electrician, Ipswich Electrical Services (2018 - 2021)
- Domestic and light commercial installs, solar PV connections and fault finding
Apprentice Electrician, Ipswich Electrical Services (2014 - 2018)

QUALIFICATIONS
Certificate III in Electrotechnology Electrician (UEE30811), TAFE Queensland, 2018
QLD Electrical Licence (unrestricted)
White Card, Working at Heights, EWP licence (yellow card), Confined Spaces
LVR and CPR (renewed 2025)
Testing and tagging

SKILLS
Switchboard installation, cable pulling and termination, PLC basics (Allen-Bradley), fault finding, reading drawings, solar PV, data cabling (Cat6)

Driver licence: Open QLD C class, own tools and ute.`;

let email = "";
let userId: string | null = null;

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

// What the user did with the job, as recorded for retraining (job_matches' feedback), once the API has written it:
// outcome 1 applied, 0 otherwise (seen, or an apply taken back), as retraining reads it.
async function feedbackOf(jobId: string) {
  const { data, error } = await admin
    .from("job_matches")
    .select("job_id, best_pos, seen_count, applied_at")
    .eq("user_id", userId!)
    .not("feedback_at", "is", null);
  if (error) throw error;
  const rows = data.map(({ applied_at, ...r }) => ({ ...r, outcome: applied_at ? 1 : 0 }));
  return { row: rows.find((r) => r.job_id === jobId) ?? null, seen: rows.filter((r) => r.seen_count > 0).length };
}

// Apply opens the job's page in a new tab and moves the job to Applied.
async function applyFirst(page: Page) {
  const opened = page.context().waitForEvent("page");
  await page
    .locator("article.job")
    .first()
    .getByRole("link", { name: /^Apply/ })
    .click();
  await (await opened).close();
}

// Against the real local API, worker, database and Gemini (the resume parse and the embeddings when the profile is
// confirmed); scoring streams to the page. Moving a job shows at once, and what the user sees and does is recorded.
test("a visitor browses, signs in, adds a resume, gets scored matches, clicks Apply and undoes, edits the profile, signs out and logs in again", async ({
  page,
}) => {
  const nav = page.getByRole("navigation", { name: "Main" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
  await expect(page.locator("article.job").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^See score for/ }).first()).toBeVisible();

  await nav.getByRole("button", { name: "Why you’re ahead" }).click();
  await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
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
  const writer = await page.context().newPage();
  await writer.setContent(`<pre style="font: 12px/1.4 sans-serif; white-space: pre-wrap"></pre>`);
  await writer.locator("pre").evaluate((el, value) => (el.textContent = value), RESUME_TEXT);
  const pdf = await writer.pdf({ format: "A4" });
  await writer.close();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "jack-obrien.pdf", mimeType: "application/pdf", buffer: pdf });

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await expect(dialog.getByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
  // Back from Google, the page reloads signed in, and the resume chosen before signing in is read.
  expect(await signInAs(page, email, "Google")).toBeNull();

  await expect(dialog.getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 3 * 60 * 1000 });
  await expect(page.getByText("jack-obrien.pdf")).toBeVisible();

  await page.getByRole("button", { name: "Find my matches" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 8 * 60 * 1000 });
  await expect(page.locator(".scan").getByRole("status")).toContainText(/Your shortlist is ready|Scoring finished/, {
    timeout: 8 * 60 * 1000,
  });

  const inYours = (await page.locator("article.job").count()) > 0;
  if (!inYours) await page.getByRole("tab", { name: "More roles" }).click();
  await page.waitForTimeout(1_000); // the top jobs on screen long enough to count as seen
  const firstTitle = (await page.locator("article.job h3").first().textContent())!;
  const firstId = (await page.locator("article.job").first().getAttribute("data-id"))!;
  await applyFirst(page);
  const toast = page.getByRole("status").filter({ hasText: "Saved to Applied." });
  await expect(toast).toBeVisible();
  // By its id: other jobs can have the same title ("Electrician").
  await expect(page.locator(`article.job[data-id="${firstId}"]`)).toHaveCount(0, { timeout: 1_500 });
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("article.job").first()).toHaveAttribute("data-id", firstId, { timeout: 1_000 });
  await expect.poll(async () => (await feedbackOf(firstId)).row?.outcome).toBe(0); // Undo clears the apply
  await applyFirst(page);
  await page.getByRole("tab", { name: "Applied" }).click(); // leaving Yours sends the jobs seen there
  await expect
    .poll(async () => feedbackOf(firstId))
    .toMatchObject({ row: { outcome: 1, best_pos: inYours ? 1 : null }, ...(inYours ? {} : { seen: 0 }) });
  if (inYours) await expect.poll(async () => (await feedbackOf(firstId)).seen).toBeGreaterThan(0);
  const clicked = page.locator("article.job").first();
  await expect(clicked).toHaveAttribute("data-id", firstId);
  await expect(clicked.locator("h3")).toHaveText(firstTitle);
  await expect(clicked).toContainText(/Applied \d{1,2} [A-Z][a-z]{2}/);
  await clicked.getByRole("button", { name: "Move back" }).click();
  await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible({ timeout: 1_000 });
  await expect.poll(async () => (await feedbackOf(firstId)).row?.outcome).toBe(0);

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Your profile" }).click();
  await expect(page.locator(".fbar")).toHaveCount(0);
  // A level other than the one read from the resume (an electrician who supervises may already be Senior).
  const level = page.getByRole("radiogroup", { name: "Level" });
  const senior = level.getByRole("radio", { name: "Senior" });
  await level.getByRole("radio", { name: (await senior.getAttribute("aria-checked")) === "true" ? "Mid" : "Senior" }).click();
  await page.getByRole("button", { name: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/); // Jobs opens on Yours, rescoring
  await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signed out." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();

  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Log in" }).click();
  await expect(dialog.getByRole("heading", { name: "Log in" })).toBeVisible();
  expect(await signInAs(page, email, "Microsoft")).toBe("email profile"); // Microsoft is asked for the email address
  await expect(page.getByRole("status").filter({ hasText: `Signed in as ${email}.` })).toBeVisible();
  // The rescore from the profile edit may still be going: it's picked up, and the headline settles once it's done.
  await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible({ timeout: 8 * 60 * 1000 });
});
