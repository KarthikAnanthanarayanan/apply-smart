import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { busyAwareFetch } from "../client.js";
import { GeminiBusyError } from "../errors.js";
import { clearMockFaults, mockEmbedding, mockFetch, queueMockFaults } from "../fakeGemini.js";
import { geminiMode } from "../mode.js";
import { responseJsonSchema } from "../../structured.js";
import { ParsedResumeSchema } from "../../../../resumes/profile.js";

const GENERATE = "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent";
const EMBED = "https://generativelanguage.googleapis.com/v1beta/models/e:batchEmbedContents";

const generateBody = (contents: string, schema: z.ZodType) => ({
  contents: [{ role: "user", parts: [{ text: contents }] }],
  systemInstruction: { parts: [{ text: "Today is 2026-12-03." }] },
  generationConfig: { responseJsonSchema: responseJsonSchema(schema) },
});
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const embedBody = (texts: string[]) => ({ requests: texts.map((text) => ({ content: { parts: [{ text }] } })) });

describe("geminiMode", () => {
  it("is live unless GEMINI_MODE names another mode", () => {
    assert.equal(geminiMode({}), "live");
    assert.equal(geminiMode({ GEMINI_MODE: " Mock " }), "mock");
    assert.throws(() => geminiMode({ GEMINI_MODE: "fake" }), /GEMINI_MODE must be one of/);
  });

  it("refuses anything but live in production", () => {
    for (const mode of ["mock"]) {
      assert.throws(() => geminiMode({ GEMINI_MODE: mode, APP_ENV: "production" }), /production must use the real Gemini API/);
    }
    assert.equal(geminiMode({ GEMINI_MODE: "live", APP_ENV: "production" }), "live");
  });
});

describe("mock Gemini", () => {
  it("answers a resume parse that passes the real schema, the same way every time", async () => {
    const body = generateBody("Resume:\nRegistered nurse, 4 years in ICU.\nBachelor of Nursing, Deakin University", ParsedResumeSchema);
    const answer = async () => {
      const res = await mockFetch(GENERATE, post(body));
      const text = (await res.json()).candidates[0].content.parts[0].text;
      return ParsedResumeSchema.parse(JSON.parse(text));
    };
    const first = await answer();
    assert.deepEqual(await answer(), first);
    assert.deepEqual(first.suggested_roles, ["Registered Nurse", "Clinical Nurse", "Practice Nurse"]);
    assert.deepEqual(first.education, [
      { qualification: "Bachelor of Nursing", institution: "Deakin University", graduation_year: null, completed: true },
    ]);
    assert.equal(first.candidate_name, null);
  });

  it("embeds each text as a unit vector, identical texts identically and shared words closer", async () => {
    const res = await mockFetch(EMBED, post(embedBody(["software engineer", "software engineer", "pastry chef"])));
    const [a, b, c] = (await res.json()).embeddings.map((e: { values: number[] }) => e.values) as number[][];
    const dot = (x: number[], y: number[]) => x.reduce((sum, v, i) => sum + v * y[i]!, 0);
    assert.equal(a!.length, 768);
    assert.ok(Math.abs(dot(a!, a!) - 1) < 1e-9);
    assert.deepEqual(a, b);
    assert.ok(dot(mockEmbedding("senior software engineer"), a!) > dot(c!, a!));
  });

  it("answers with each queued fault once, then normally", async () => {
    clearMockFaults();
    queueMockFaults("generation", "429", "malformed");
    const body = generateBody("hi", z.object({ a: z.string() }));
    const fetcher = busyAwareFetch(mockFetch);
    await assert.rejects(fetcher(GENERATE, post(body)), (err) => err instanceof GeminiBusyError && err.status === 429 && !err.daily);
    const malformed = await (await fetcher(GENERATE, post(body))).json();
    assert.equal(malformed.candidates[0].content.parts[0].text, "{not json");
    assert.equal((await fetcher(GENERATE, post(body))).status, 200);
  });

  it("faults every request whose text carries a [[gemini:...]] marker", async () => {
    const res = await mockFetch(GENERATE, post(generateBody("Resume [[gemini:500]]", z.object({}))));
    assert.equal(res.status, 500);
  });
});
