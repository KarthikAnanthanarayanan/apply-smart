import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { buildClassificationInstruction } from "../titleClassification.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

function exampleAnswers(): string[] {
  const instruction = buildClassificationInstruction([], 5);
  const examples = instruction.slice(instruction.indexOf("Examples:"));
  return [...examples.matchAll(/^- ".*": (.+)$/gm)].map((match) => match[1]!.trim()).filter((answer) => answer !== "empty list");
}

describe("classification rules", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  before(() => client.connect());
  after(() => client.end());

  it("give only real standard title names as example answers, as Gemini must answer", async () => {
    const answers = exampleAnswers();
    assert.ok(answers.length >= 5);
    const { rows } = await client.query<{ name: string }>("select name from standard_titles where name = any($1)", [answers]);
    const found = new Set(rows.map((row) => row.name));
    assert.deepEqual(
      answers.filter((answer) => !found.has(answer)),
      [],
    );
  });
});
