import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

// Runs search_matches against the database inside a transaction that is rolled back, so nothing is left behind.
describe("search_matches", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const alice = randomUUID();
  const bob = randomUUID();
  const aliceJob = randomUUID();
  const bobJob = randomUUID();
  const vector = (first: number) => `[${[first, ...Array(767).fill(0)].join(",")}]`;

  before(async () => {
    await client.connect();
    await client.query("begin");
    for (const id of [alice, bob]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [id]);
    }
    const { rows } = await client.query(
      "insert into companies (name, job_board, company_board_id) values ('Acme Health', 'greenhouse', $1) returning id",
      [`test-${alice}`],
    );
    for (const [id, title] of [
      [aliceJob, "Registered Nurse"],
      [bobJob, "Registered Nurse, Emergency"],
    ]) {
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, raw_data, embedding)
         values ($1::uuid, $2, 'Acme Health', $1::text, $1::text, $3, '{"content": "Caring for patients in our wards"}', $4)`,
        [id, rows[0].id, title, vector(1)],
      );
    }
    await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 80), ($3, $4, 90)", [
      alice,
      aliceJob,
      bob,
      bobJob,
    ]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  const search = async (userId: string, query: string, embedding: string | null = null) =>
    (await client.query<{ job_id: string; match_score: number; text_rank: number; similarity: number }>("select * from search_matches($1, $2, $3)", [userId, query, embedding])).rows;

  it("returns only the user's own matches", async () => {
    // Both jobs match the words and the embedding; each user sees only theirs.
    const aliceResults = await search(alice, "nurse patients", vector(1));
    assert.deepEqual(aliceResults.map((r) => r.job_id), [aliceJob]);
    assert.equal(aliceResults[0].match_score, 80);
    assert.ok(aliceResults[0].text_rank > 0);
    assert.ok(Math.abs(aliceResults[0].similarity - 1) < 1e-6);
    assert.deepEqual((await search(bob, "nurse", vector(1))).map((r) => r.job_id), [bobJob]);
  });

  it("returns nothing to a signed-in user searching someone else's matches", async () => {
    await client.query("savepoint signed_in");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: bob, role: "authenticated" })]);
    try {
      assert.deepEqual(await search(alice, "nurse", vector(1)), []);
      assert.deepEqual((await search(bob, "nurse")).map((r) => r.job_id), [bobJob]);
    } finally {
      await client.query("rollback to savepoint signed_in");
    }
  });

  it("leaves out matches that fit neither the words nor the meaning", async () => {
    assert.deepEqual(await search(alice, "welder", vector(-1)), []);
  });
});
