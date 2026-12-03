import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { busyAwareFetch } from "../client.js";
import { GeminiBusyError } from "../errors.js";
import { clearMockFaults, mockAnswer, mockEmbedding, mockFetch, queueMockFaults } from "../fakeGemini.js";
import { cappedFetch, countCalls, MissingFixtureError, recordingFetch, replayFetch } from "../fixtures.js";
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
    for (const mode of ["mock", "record", "replay"]) {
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
    assert.deepEqual(first.suggested_roles, ["Registered Nurse", "Clinical Nurse"]);
    assert.deepEqual(first.education, ["Bachelor of Nursing, Deakin University"]);
    assert.equal(first.candidate_name, null);
  });

  it("scores every job in a batch, one item per job number", () => {
    const schema = z.array(z.object({ job: z.number().int(), score: z.number().int().min(0).max(100) }));
    const contents =
      "Job 0: Nurse at A\nThey want: Nurse\nx\n\n---\n\nJob 1: Chef at B\nThey want: Nurse\ny\n\nScore all 2 jobs: return exactly 2 items";
    const answer = mockAnswer(generateBody(contents, schema)) as { job: number; score: number }[];
    assert.deepEqual(
      answer.map((a) => a.job),
      [0, 1],
    );
    assert.ok(answer[0]!.score > answer[1]!.score, "the job whose title matches the wanted role scores higher");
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

describe("record and replay", () => {
  it("replays what was recorded, embeddings per text whatever batch they come in", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gemini-fixtures-"));
    const record = recordingFetch(mockFetch, dir);
    const body = generateBody("Resume:\nAccountant", ParsedResumeSchema);
    const recorded = await (await record(GENERATE, post(body))).json();
    await record(EMBED, post(embedBody(["accountant", "nurse"])));

    const replay = replayFetch(dir);
    assert.deepEqual(await (await replay(GENERATE, post(body))).json(), recorded);
    const replayed = await (await replay(EMBED, post(embedBody(["nurse"])))).json();
    assert.deepEqual(replayed.embeddings[0].values, mockEmbedding("nurse"));
    assert.equal(readdirSync(dir).length, 3);
  });

  it("fails loudly when a fixture is missing", async () => {
    const replay = replayFetch(mkdtempSync(path.join(tmpdir(), "gemini-fixtures-")));
    await assert.rejects(replay(EMBED, post(embedBody(["never recorded"]))), MissingFixtureError);
  });
});

describe("the real-call cap", () => {
  it("logs each real call and stops the process instead of sending the one over the cap", async () => {
    const ledger = path.join(mkdtempSync(path.join(tmpdir(), "gemini-ledger-")), "ledger.md");
    const sent: string[] = [];
    const exits: number[] = [];
    // Counting happens only for the real fetch, so this test briefly restores it and answers from a local stand-in.
    const answer: typeof fetch = async (input) => {
      sent.push(String(input));
      return mockFetch(input, post(embedBody(["x"])));
    };
    const capped = cappedFetch(answer, { GEMINI_REAL_CALL_CAP: "2", GEMINI_LEDGER_FILE: ledger }, (code) => exits.push(code));
    await capped(EMBED, post(embedBody(["x"])));
    await capped(EMBED, post(embedBody(["y"])));
    await assert.rejects(capped(EMBED, post(embedBody(["z"]))), /cap reached/);
    assert.equal(sent.length, 2);
    assert.deepEqual(exits, [70]);
    assert.equal(countCalls(ledger), 2);
    assert.match(readFileSync(ledger, "utf8"), /\| 2 \| .* \| embeddings \(1 texts\) \| HTTP 200 \|/);
  });
});
