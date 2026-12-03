import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { embeddingTexts, requestPurpose, requestText, type GeminiRequestBody } from "./fakeGemini.js";

// GEMINI_MODE=record and replay. A generation is saved under a hash of its request's contents and answer schema (not
// its system instruction, which carries today's date), an embedding under a hash of its one text, so a replay finds
// them whatever batch a text comes in.

type Transport = typeof fetch;

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 24);
}

function generationKey(body: GeminiRequestBody): string {
  return sha(JSON.stringify([requestText(body), body.generationConfig?.responseJsonSchema ?? null]));
}

const isEmbedding = (url: string) => /:(batchEmbedContents|embedContent)\b/.test(url);
const urlOf = (input: Parameters<Transport>[0]) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const bodyOf = (init: RequestInit | undefined) => JSON.parse(typeof init?.body === "string" ? init.body : "{}") as GeminiRequestBody;

// Sends the request for real, then saves the answer. Only successful answers are saved.
export function recordingFetch(real: Transport, dir: string): Transport {
  return async (input, init) => {
    const url = urlOf(input);
    const body = bodyOf(init);
    const res = await real(input, init);
    if (!res.ok) return res;
    const text = await res.text();
    mkdirSync(dir, { recursive: true });
    const answer = JSON.parse(text) as { embeddings?: { values?: number[] }[] };
    if (isEmbedding(url)) {
      embeddingTexts(body).forEach((t, i) => {
        writeFileSync(path.join(dir, `embed-${sha(t)}.json`), JSON.stringify({ text: t, values: answer.embeddings?.[i]?.values }));
      });
    } else {
      const fixture = { purpose: requestPurpose(url, body), request: body, response: answer };
      writeFileSync(path.join(dir, `generate-${generationKey(body)}.json`), JSON.stringify(fixture, null, 2));
    }
    return new Response(text, { status: res.status, headers: res.headers });
  };
}

export class MissingFixtureError extends Error {}

// Answers from saved fixtures only; a request with none fails loudly, naming the fixture it looked for.
export function replayFetch(dir: string): Transport {
  return async (input, init) => {
    const url = urlOf(input);
    const body = bodyOf(init);
    const read = (file: string, what: string) => {
      const full = path.join(dir, file);
      if (!existsSync(full)) throw new MissingFixtureError(`GEMINI_MODE=replay has no fixture for ${what} (${full})`);
      return JSON.parse(readFileSync(full, "utf8"));
    };
    let answer: unknown;
    if (isEmbedding(url)) {
      answer = {
        embeddings: embeddingTexts(body).map((t) => ({
          values: read(`embed-${sha(t)}.json`, `the embedding of "${t.slice(0, 80)}"`).values,
        })),
      };
    } else {
      answer = read(`generate-${generationKey(body)}.json`, `this ${requestPurpose(url, body)}`).response;
    }
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  };
}

// ---- The real-call cap and ledger ----

const nativeFetch = globalThis.fetch;

// With GEMINI_REAL_CALL_CAP set, every request that reaches Google is counted in GEMINI_LEDGER_FILE (shared by the API,
// worker and scripts), and the request that would go over the cap stops the process instead of being sent.
export function cappedFetch(
  real: Transport,
  env: NodeJS.ProcessEnv = process.env,
  exit: (code: number) => void = (code) => process.exit(code),
): Transport {
  const cap = Number(env.GEMINI_REAL_CALL_CAP?.trim() || NaN);
  const ledger = env.GEMINI_LEDGER_FILE?.trim();
  if (!Number.isFinite(cap) && !ledger) return real;
  if (!ledger) throw new Error("GEMINI_REAL_CALL_CAP needs GEMINI_LEDGER_FILE, the file real calls are counted in");
  return async (input, init) => {
    // A test's stand-in for fetch answers without reaching Google, so it isn't a real call.
    if (globalThis.fetch !== nativeFetch) return real(input, init);
    const url = urlOf(input);
    const body = bodyOf(init);
    const purpose = requestPurpose(url, body);
    const number = withLock(ledger, () => {
      const made = countCalls(ledger);
      if (Number.isFinite(cap) && made >= cap) return null;
      appendLedger(ledger, `| ${made + 1} | ${new Date().toISOString()} | ${purpose} | sent | | | |`);
      return made + 1;
    });
    if (number === null) {
      console.error(`Real Gemini call cap reached (${cap} calls, ${ledger}): refusing "${purpose}" and stopping the process`);
      exit(70);
      throw new Error("Real Gemini call cap reached");
    }
    const res = await real(input, init);
    let usage = "";
    if (res.ok) {
      const copy = (await res
        .clone()
        .json()
        .catch(() => ({}))) as { usageMetadata?: Record<string, number> };
      const u = copy.usageMetadata ?? {};
      usage = `${u.promptTokenCount ?? ""} | ${u.candidatesTokenCount ?? ""} | ${u.totalTokenCount ?? ""}`;
    }
    appendLedger(ledger, `| ${number} | ${new Date().toISOString()} | ${purpose} | HTTP ${res.status} | ${usage || " | | "} |`);
    return res;
  };
}

const HEADER = "| # | Time | Purpose | Status | Prompt tokens | Output tokens | Total tokens |\n|---|---|---|---|---|---|---|\n";

function appendLedger(file: string, line: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) writeFileSync(file, `# Real Gemini calls\n\n${HEADER}`);
  appendFileSync(file, `${line}\n`);
}

// Calls sent: one "sent" row each (a finished call adds a second row with its status).
export function countCalls(file: string): number {
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => /^\| \d+ \|.*\| sent \|/.test(line)).length;
}

// A lock directory, so the API and worker processes can't both take the last call under the cap.
function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // A lock left by a process that died holding it is taken over after 30 seconds.
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    rmdirSync(lock);
  }
}
