import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// GEMINI_MODE=mock: answers Gemini's REST requests here, without the network. The same request always gets the same
// answer. Generation answers are built from the request's responseJsonSchema, so they pass the same validation a
// real answer does; embeddings are hash-seeded unit vectors.

export const EMBEDDING_DIMENSIONS = 768;

// A fault a mock request answers with instead of a normal answer:
//   429, 429-daily, 500, 503: that HTTP status (429-daily names a per-day quota, like Google's daily 429)
//   timeout: no answer until the request's own timeout aborts it
//   malformed: text that isn't JSON
//   empty: no candidates at all
//   partial: a scoring or rewrite answer missing its last item
export const MOCK_FAULTS = ["429", "429-daily", "500", "503", "timeout", "malformed", "empty", "partial"] as const;
export type MockFault = (typeof MOCK_FAULTS)[number];
type Work = "generation" | "embedding";

// Faults queued for the next requests, per kind of work, taken one per request. Tests in this process push them with
// queueMockFaults; another process (the API or the worker under an e2e test) reads them from GEMINI_MOCK_FAULT_FILE,
// a JSON file {"generation": ["429", ...], "embedding": [...]} rewritten as each is taken.
const queued: Record<Work, MockFault[]> = { generation: [], embedding: [] };

export function queueMockFaults(work: Work, ...faults: MockFault[]): void {
  queued[work].push(...faults);
}

export function clearMockFaults(): void {
  queued.generation.length = 0;
  queued.embedding.length = 0;
}

function nextFault(work: Work, requestText: string): MockFault | null {
  // A marker in the request itself, e.g. a resume containing [[gemini:500]], faults every request carrying it.
  const marked = requestText.match(/\[\[gemini:([a-z0-9-]+)\]\]/)?.[1];
  if (marked && (MOCK_FAULTS as readonly string[]).includes(marked)) return marked as MockFault;
  if (queued[work].length > 0) return queued[work].shift()!;
  const file = process.env.GEMINI_MOCK_FAULT_FILE?.trim();
  if (!file) return null;
  let faults: Partial<Record<Work, string[]>>;
  try {
    faults = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const fault = faults[work]?.shift();
  if (!fault) return null;
  writeFileSync(file, JSON.stringify(faults));
  if (!(MOCK_FAULTS as readonly string[]).includes(fault)) throw new Error(`Unknown mock Gemini fault "${fault}" in ${file}`);
  return fault as MockFault;
}

// The fetch the Gemini SDK uses in mock mode.
export const mockFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as GeminiRequestBody;
  const work: Work = /:(batchEmbedContents|embedContent)\b/.test(url) ? "embedding" : "generation";
  const fault = nextFault(work, JSON.stringify(body));
  if (fault) return faultResponse(fault, init?.signal ?? undefined, work, body);
  if (work === "embedding") return json(200, { embeddings: embeddingTexts(body).map((text) => ({ values: mockEmbedding(text) })) });
  if (!/:generateContent\b/.test(url)) return json(404, { error: { code: 404, message: `mock Gemini has no ${url}` } });
  return json(200, generationResponse(JSON.stringify(mockAnswer(body)), body));
};

export interface GeminiRequestBody {
  contents?: { parts?: { text?: string }[] }[];
  systemInstruction?: { parts?: { text?: string }[] };
  generationConfig?: { responseJsonSchema?: JsonSchema };
  requests?: { content?: { parts?: { text?: string }[] } }[];
}

export function requestText(body: GeminiRequestBody): string {
  return (body.contents ?? [])
    .flatMap((c) => c.parts ?? [])
    .map((p) => p.text ?? "")
    .join("\n");
}

export function embeddingTexts(body: GeminiRequestBody): string[] {
  return (body.requests ?? []).map((r) => (r.content?.parts ?? []).map((p) => p.text ?? "").join("\n"));
}

// What a request is for, from the answer it asks for: for logs and the real-call ledger.
export function requestPurpose(url: string, body: GeminiRequestBody): string {
  if (/:(batchEmbedContents|embedContent)\b/.test(url)) return `embeddings (${embeddingTexts(body).length} texts)`;
  const schema = body.generationConfig?.responseJsonSchema;
  const props = schema?.properties ?? schema?.items?.properties ?? {};
  if ("suggested_roles" in props) return "resume parse";
  if ("score" in props) return "scoring batch";
  if ("text" in props && "note" in props) return "note rewrite";
  return "generation";
}

// A deterministic unit vector for a text: the normalised sum of one hash-seeded vector per word, so texts sharing
// words point in similar directions (titles that share words come out similar, as with the real model).
export function mockEmbedding(text: string): number[] {
  const words = text.toLowerCase().match(/[a-z0-9+#]+/g) ?? [text];
  const sum = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of words) {
    const vector = seededVector(word);
    for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) sum[i]! += vector[i]!;
  }
  const length = Math.hypot(...sum) || 1;
  return sum.map((value) => value / length);
}

function seededVector(seed: string): number[] {
  const values: number[] = [];
  for (let block = 0; values.length < EMBEDDING_DIMENSIONS; block++) {
    const digest = createHash("sha256").update(`${seed}#${block}`).digest();
    for (let i = 0; i + 1 < digest.length && values.length < EMBEDDING_DIMENSIONS; i += 2) {
      values.push(digest.readUInt16BE(i) / 32767.5 - 1);
    }
  }
  return values;
}

function hash(text: string): number {
  return createHash("sha256").update(text).digest().readUInt32BE(0);
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function generationResponse(text: string, body: GeminiRequestBody): Record<string, unknown> {
  const promptTokens = Math.ceil((requestText(body).length + JSON.stringify(body.systemInstruction ?? "").length) / 4);
  const outputTokens = Math.ceil(text.length / 4);
  return {
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: promptTokens, candidatesTokenCount: outputTokens, totalTokenCount: promptTokens + outputTokens },
    modelVersion: "mock",
  };
}

async function faultResponse(fault: MockFault, signal: AbortSignal | undefined, work: Work, body: GeminiRequestBody): Promise<Response> {
  switch (fault) {
    case "429":
      return json(429, { error: { code: 429, message: "mock: per-minute quota", details: [{ violations: [{ quotaId: "PerMinute" }] }] } });
    case "429-daily":
      return json(429, {
        error: { code: 429, message: "mock: daily quota", details: [{ violations: [{ quotaId: "GenerateRequestsPerDay" }] }] },
      });
    case "500":
      return json(500, { error: { code: 500, message: "mock: internal error" } });
    case "503":
      return json(503, { error: { code: 503, message: "mock: overloaded" } });
    case "timeout":
      return new Promise<Response>((_, reject) => {
        if (!signal) return reject(new Error("mock timeout fault needs an abort signal"));
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    case "malformed":
      return json(200, generationResponse("{not json", body));
    case "empty":
      return json(200, work === "embedding" ? { embeddings: [] } : { candidates: [] });
    case "partial": {
      if (work === "embedding")
        return json(200, {
          embeddings: embeddingTexts(body)
            .slice(1)
            .map((t) => ({ values: mockEmbedding(t) })),
        });
      const answer = mockAnswer(body);
      return json(200, generationResponse(JSON.stringify(Array.isArray(answer) ? answer.slice(0, -1) : answer), body));
    }
  }
}

// ---- Answers built from the response schema ----

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  default?: unknown;
}

export function mockAnswer(body: GeminiRequestBody): unknown {
  const schema = body.generationConfig?.responseJsonSchema ?? { type: "object", properties: {} };
  const text = requestText(body);
  const context: AnswerContext = { text, system: (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join("\n") };
  if (schema.type === "array") {
    const count = Number(text.match(/(?:return exactly|Score all) (\d+)/i)?.[1] ?? 1);
    return Array.from({ length: count }, (_, i) => valueFor(schema.items ?? {}, { ...context, index: i }, ""));
  }
  return valueFor(schema, context, "");
}

interface AnswerContext {
  text: string;
  system: string;
  index?: number;
  parent?: string; // the key of the object this value is in
}

function valueFor(schema: JsonSchema, context: AnswerContext, key: string): unknown {
  if (schema.anyOf) {
    const nonNull = schema.anyOf.find((option) => option.type !== "null");
    return key === "candidate_name" || !nonNull ? null : valueFor(nonNull, context, key);
  }
  // The name a resume gives is left out, so the summary check never asks again.
  if (key === "candidate_name") return null;
  const special = semanticValue(schema, context, key);
  if (special !== undefined) return special;
  if (schema.enum) return schema.enum[hash(`${key}|${context.text}|${context.index}`) % schema.enum.length];
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  switch (type) {
    case "object":
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([name, prop]) => [name, valueFor(prop, { ...context, parent: key }, name)]),
      );
    case "array": {
      const length = Math.min(Math.max(schema.minItems ?? 0, 1), schema.maxItems ?? 1);
      return Array.from({ length }, (_, i) => valueFor(schema.items ?? {}, { ...context, index: context.index ?? i }, key));
    }
    case "integer":
    case "number":
      return Math.max(schema.minimum ?? 0, Math.min(schema.maximum ?? 1, 1));
    case "boolean":
      return hash(`${key}|${context.index}`) % 2 === 0;
    case "null":
      return null;
    default:
      return `Mock ${key || "text"}`;
  }
}

const ROLE_KEYWORDS: [RegExp, string[], (typeof LEVEL_ORDER)[number]][] = [
  [/\bnurs(e|ing)\b/i, ["Registered Nurse", "Clinical Nurse"], "mid"],
  [/\baccount(ant|ing)\b/i, ["Accountant", "Financial Accountant"], "mid"],
  [/\b(computer science|software|developer|programming)\b/i, ["Software Engineer", "Graduate Software Engineer"], "entry"],
];
const LEVEL_ORDER = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// Answers for the fields whose value the app reads, so a mock run behaves like a real one.
function semanticValue(schema: JsonSchema, context: AnswerContext, key: string): unknown {
  const { text, index = 0 } = context;
  const job = scoringJob(text, index);
  switch (key) {
    case "suggested_roles": {
      const stated = text
        .match(/MOCK_ROLES:\s*(.+)/)?.[1]
        ?.split(",")
        .map((r) => r.trim())
        .filter(Boolean);
      return (stated ?? ROLE_KEYWORDS.find(([pattern]) => pattern.test(text))?.[1] ?? ["Administration Officer"]).slice(0, 5);
    }
    case "level":
      if (schema.enum) return ROLE_KEYWORDS.find(([pattern]) => pattern.test(text))?.[2] ?? "junior";
      return undefined;
    case "years_experience":
      return /\bstudent\b/i.test(text) ? 0 : 3;
    case "summary":
      return `Resume with ${text.split(/\s+/).length} words, read by the mock Gemini.`;
    case "skills":
      return (text.match(/Skills?:\s*(.+)/i)?.[1] ?? "Communication, Teamwork")
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 30);
    case "education":
      return text
        .split("\n")
        .filter((line) => /\b(bachelor|master|diploma|university|degree|certificate)\b/i.test(line))
        .map((l) => l.trim())
        .slice(0, 4);
    case "experience":
    case "projects":
      return [];
    case "job":
    case "note":
      if (schema.type === "integer") return index;
      if (context.parent === "checks")
        return `The ${job?.title ?? "role"} ad lists a certificate as desirable, and your resume only partly shows it (item ${index + 1}).`;
      return job
        ? `${job.title} at ${job.company} lists duties that your resume covers in several roles, number ${index + 1} in this batch.`
        : `Your resume shows work that this ad lists among its main duties, number ${index + 1}.`;
    case "score":
      return job ? scoreFor(job, context.system) : 50;
    case "text":
      return `The ad lists duties your resume covers in earlier roles, rewritten as note ${index + 1}.`;
    case "meets_requirement":
      return false;
    case "resume_shows":
      // Every fifth job's check says they meet it, which the run holds back and asks to have rewritten, as with Gemini.
      return index % 5 === 4 ? "yes" : "partly";
    default:
      return undefined;
  }
}

function scoringJob(text: string, index: number): { title: string; company: string; wants: string } | null {
  const line = text.match(new RegExp(`^Job ${index}: (.+) at (.+)$`, "m"));
  if (!line) return null;
  const wants = text.slice(line.index).match(/^They want: (.+)$/m)?.[1] ?? "";
  return { title: line[1]!, company: line[2]!, wants };
}

// Higher when the job's title shares words with the role it was found for, so the feed's order means something.
function scoreFor(job: { title: string; wants: string }, system: string): number {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]+/g) ?? []);
  const title = words(job.title);
  const wanted = words(job.wants);
  const shared = [...title].filter((w) => wanted.has(w)).length;
  const overlap = title.size === 0 ? 0 : shared / title.size;
  return Math.min(100, Math.round(30 + overlap * 50 + (hash(`${job.title}|${system.length}`) % 20)));
}
