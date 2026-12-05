import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { isLocalUrl } from "../../src/site/localOnly";
import { admin, createSession } from "./session";

// Resume uploads through the real local API, queue and worker, with Gemini mocked: start the stack with
// `npm run dev:mock` (server/), which answers every parse after GEMINI_MOCK_GENERATE_MS, takes faults from
// server/data/gemini-faults.json and trusts one proxy hop, then `npm run e2e:uploads` (frontend/). Skipped otherwise, so
// a normal run never sends 50 parses to the real Gemini. Each user is a client of their own, as people uploading at once
// are: their requests name a different address in X-Forwarded-For, so the API's per-address limit counts them apart.
const root = fileURLToPath(new URL("../../..", import.meta.url));
const FAULT_FILE = `${root}server/data/gemini-faults.json`;
const USERS = 50;
const API = process.env.E2E_API_URL ?? "http://localhost:3001/api/v1";
if (!isLocalUrl(API)) throw new Error(`E2E_API_URL must be the local API, not ${API}`);

test.skip(process.env.E2E_GEMINI !== "mock", "needs the stack started with npm run dev:mock (server/)");
test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "the API is the same at every size"));

const users: string[] = [];
test.afterAll(async () => {
  writeFileSync(FAULT_FILE, "{}");
  for (const userId of users.splice(0)) {
    const { data: files } = await admin.storage.from("resumes").list(userId);
    if (files?.length) await admin.storage.from("resumes").remove(files.map((file) => `${userId}/${file.name}`));
    await admin.auth.admin.deleteUser(userId);
  }
});

async function resumePdf(page: Page, marker: string): Promise<Buffer> {
  const text = readFileSync(`${root}server/src/test-resumes/personas/graduate_nurse.txt`, "utf8");
  await page.setContent(`<pre style="font: 12px/1.4 sans-serif; white-space: pre-wrap"></pre>`);
  await page.locator("pre").evaluate((el, value) => (el.textContent = value), `${text}\n\nRef ${marker}`);
  return page.pdf({ format: "A4" });
}

async function newUser(tag: string): Promise<string> {
  const email = `e2e-uploads-${tag}-${Date.now()}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  return (await createSession(email)).access_token;
}

// Uploads the file and waits until it's parsed: the time from sending it to its resume being ready, and its status.
let clients = 0;
async function uploadAndWait(request: APIRequestContext, token: string, pdf: Buffer): Promise<{ ms: number; status: string }> {
  const headers = { Authorization: `Bearer ${token}`, "X-Forwarded-For": `10.0.0.${++clients}` };
  const start = Date.now();
  const sent = await request.post(`${API}/resume`, {
    headers,
    multipart: { file: { name: "resume.pdf", mimeType: "application/pdf", buffer: pdf } },
  });
  expect(sent.status(), await sent.text()).toBe(200);
  for (;;) {
    const res = await request.get(`${API}/resume`, { headers });
    const { status } = (await res.json()) as { status?: string };
    if (!status) return { ms: Date.now() - start, status: `${res.status()} ${await res.text()}` };
    if (status !== "parsing") return { ms: Date.now() - start, status };
    if (Date.now() - start > 60_000) return { ms: Date.now() - start, status: "still parsing after 60s" };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test.describe.configure({ mode: "serial" });

test("a 429 from Gemini is retried once, then the fallback model reads the resume", async ({ page, request }) => {
  mkdirSync(`${root}server/data`, { recursive: true });
  const token = await newUser("failover");
  const pdf = await resumePdf(page, "failover");
  writeFileSync(FAULT_FILE, JSON.stringify({ generation: ["429", "429"] })); // the first try and its retry are refused
  const { ms, status } = await uploadAndWait(request, token, pdf);
  expect(status).toBe("ready");
  expect(JSON.parse(readFileSync(FAULT_FILE, "utf8")).generation).toEqual([]); // both refusals were met
  console.log(`429 failover: ready ${ms}ms after the upload`);
});

test(`${USERS} people uploading at once each wait little more than one parse`, async ({ page, request }) => {
  test.setTimeout(5 * 60_000);
  writeFileSync(FAULT_FILE, "{}");
  const one = await uploadAndWait(request, await newUser("alone"), await resumePdf(page, "alone"));
  expect(one.status).toBe("ready");

  const tokens = await Promise.all(Array.from({ length: USERS }, (_, i) => newUser(`many${i}`)));
  const pdfs: Buffer[] = [];
  for (let i = 0; i < USERS; i++) pdfs.push(await resumePdf(page, `many-${i}`)); // a different file each, so none is skipped as seen before
  const results = await Promise.all(tokens.map((token, i) => uploadAndWait(request, token, pdfs[i]!)));

  expect(results.filter((r) => r.status !== "ready")).toEqual([]);
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`one upload alone: ${one.ms}ms; ${USERS} at once: median ${times[USERS >> 1]}ms, slowest ${times.at(-1)}ms`);
  // Waiting no longer than one parse: the slowest of the 50 is ready within about two parses' time.
  expect(times.at(-1)!).toBeLessThan(2 * one.ms + 1_000);
});
