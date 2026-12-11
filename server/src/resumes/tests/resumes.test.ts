import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { loadResumeStatus } from "../resumes.js";

const { DATABASE_URL } = process.env;

describe("loadResumeStatus", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  // The user's newest upload, still parsing, uploaded this long ago, stored under the name it was uploaded under.
  const parsing = async (age: string) =>
    (
      await client.query<{ id: string }>(
        `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status)
         values ($1, $2, $3, now() - $4::interval, 'parsing') returning id`,
        [user, `${user}/R=C3=A9sum=C3=A9.pdf`, randomUUID(), age],
      )
    ).rows[0]!.id;

  it("says one parsing for over an hour failed, so the page stops waiting and asks for it again", async () => {
    const resumeId = await parsing("90 minutes");
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "failed", profile: null, fileName: "Résumé.pdf" });
  });

  it("says a resume uploaded a few minutes ago is still parsing", async () => {
    const resumeId = await parsing("10 minutes");
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "parsing", profile: null, fileName: "Résumé.pdf" });
  });
});
