import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";

const { DATABASE_URL } = process.env;

// The resume functions of migration 0097 against the database, inside a transaction that is rolled back.
describe("resume SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("begin");
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  const add = async (hash: string, limit = 5) =>
    (await client.query("select * from add_resume($1, $2, $3, $4)", [user, `${user}/${hash}.pdf`, hash, limit])).rows[0] ?? null;
  const rows = async () =>
    (await client.query("select file_hash, parse_status, gemini_profile from resumes where user_id = $1 order by file_hash", [user])).rows;

  it("counts the uploads of the last 24 hours, each a row, against the day's limit", async () => {
    await client.query("savepoint s");
    await add("old");
    await client.query("update resumes set uploaded_at = now() - interval '25 hours' where file_hash = 'old'");
    for (const hash of ["a", "b", "c", "d"]) assert.equal((await add(hash)).added, true);
    // Uploaded again, a file that didn't fail returns its row, whatever the count.
    assert.deepEqual([(await add("a")).added, (await add("a")).file_path], [false, `${user}/a.pdf`]);
    assert.equal((await add("e")).added, true);
    assert.equal(await add("f"), null, "a sixth in 24 hours");
    // A failed one uploaded again is a new upload, so it counts too.
    await client.query("update resumes set parse_status = 'failed' where file_hash = 'a'");
    assert.equal(await add("a"), null);
    assert.equal((await add("a", 7)).added, true);
    assert.deepEqual(
      // Both rows were added in this transaction, so they share uploaded_at: compare them in either order.
      (await rows())
        .filter((r) => r.file_hash === "a")
        .map((r) => r.parse_status)
        .sort(),
      ["failed", "parsing"],
    );
    await client.query("rollback to savepoint s");
  });

  it("retires the resumes before one: deleted after a day, kept failed without their parse until then", async () => {
    await client.query("savepoint s");
    const insert = (hash: string, path: string, status: string, age: string) =>
      client.query(
        `insert into resumes (user_id, file_path, file_hash, parse_status, gemini_profile, uploaded_at)
         values ($1, $2, $3, $4, '{"summary": "s"}', now() - $5::interval) returning id`,
        [user, `${user}/${path}`, hash, status, age],
      );
    await insert("expired", "Old.pdf", "ready", "3 days");
    await insert("recent", "Recent.pdf", "ready", "3 hours");
    await insert("same", "Same.pdf", "failed", "2 hours");
    const keep = (await insert("keep", "Keep.pdf", "ready", "1 hour")).rows[0].id;
    await insert("newer", "Same.pdf", "parsing", "0 hours");

    const paths = (await client.query("select * from retire_older_resumes($1) as path order by 1", [keep])).rows.map((r) => r.path);
    // Same.pdf's file is the newer upload's, still parsing.
    assert.deepEqual(paths, [`${user}/Old.pdf`, `${user}/Recent.pdf`]);
    assert.deepEqual(
      (await rows()).map((r) => [r.file_hash, r.parse_status, r.gemini_profile !== null]),
      [
        ["keep", "ready", true],
        ["newer", "parsing", true],
        ["recent", "failed", false],
        ["same", "failed", false],
      ],
    );
    await client.query("rollback to savepoint s");
  });

  it("finds the resume files no parse is waiting for, once they're an hour old", async () => {
    await client.query("savepoint s");
    await client.query(
      `insert into resumes (user_id, file_path, file_hash, parse_status) values
       ($1::uuid, $1 || '/Parsing.pdf', 'p', 'parsing'), ($1::uuid, $1 || '/Failed.pdf', 'f', 'failed')`,
      [user],
    );
    await client.query(
      `insert into storage.objects (bucket_id, name, created_at, updated_at) values
       ('resumes', $1 || '/Parsing.pdf', now() - interval '2 hours', now() - interval '2 hours'),
       ('resumes', $1 || '/Failed.pdf', now() - interval '2 hours', now() - interval '2 hours'),
       ('resumes', $1 || '/0123abcd.pdf', now() - interval '2 days', now() - interval '2 days'),
       ('resumes', $1 || '/Just stored.pdf', now(), now())`,
      [user],
    );
    const names = (await client.query("select * from unneeded_resume_files() as name")).rows.map((r) => r.name);
    assert.deepEqual(
      names.filter((name) => name.startsWith(user)),
      [`${user}/0123abcd.pdf`, `${user}/Failed.pdf`],
    );
    await client.query("rollback to savepoint s");
  });
});
