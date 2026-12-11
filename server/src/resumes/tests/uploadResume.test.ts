import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { supabase } from "../../../../database/client.js";
import { downloadResumeFile } from "../../../../database/queries/resumes.js";
import type { ParseResumeData } from "../resumes.js";
import { DAILY_LIMIT, DAILY_PARSES, uploadResume } from "../uploadResume.js";

const { DATABASE_URL } = process.env;
const PDF = new Uint8Array(Buffer.from("%PDF-1.7\nresume"));
const PDF_HASH = createHash("sha256").update(PDF).digest("hex");

// Against the database and Storage, each test with a user of its own, deleted after with their files.
describe("uploadResume", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const users: string[] = [];
  const realFetch = globalThis.fetch;

  before(() => client.connect());
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(async () => {
    for (const user of users) {
      const { data } = await supabase.storage.from("resumes").list(user);
      if (data?.length) await supabase.storage.from("resumes").remove(data.map((file) => `${user}/${file.name}`));
    }
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    await client.end();
  });

  const newUser = async () => {
    const user = randomUUID();
    users.push(user);
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    return user;
  };
  // A resume of the user's, uploaded age ago.
  const stored = async (user: string, status: string, hash = PDF_HASH, age = "1 hour", name = "Resume.pdf") =>
    (
      await client.query<{ id: string }>(
        `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status)
         values ($1, $2, $3, now() - $4::interval, $5) returning id`,
        [user, `${user}/${name}`, hash, age, status],
      )
    ).rows[0]!.id;
  const rows = async (user: string) => {
    const sql = "select id, parse_status from resumes where user_id = $1 order by uploaded_at";
    return (await client.query<{ id: string; parse_status: string }>(sql, [user])).rows;
  };
  const isStored = async (path: string) => (await downloadResumeFile(path)) !== null;

  describe("of a file already uploaded", () => {
    it("queues the latest resume's parse again when it's still parsing (its parse may be lost), storing its file again", async () => {
      const user = await newUser();
      const id = await stored(user, "parsing");
      const queued: ParseResumeData[] = [];
      const result = await uploadResume(async (data) => void queued.push(data), user, PDF, "Other name.pdf");
      assert.deepEqual(result, { ok: true, resumeId: id, status: "parsing" });
      assert.deepEqual(queued, [{ userId: user, resumeId: id }]);
      assert.ok(await isStored(`${user}/Resume.pdf`), "under the name it was first uploaded under");
      assert.equal(await isStored(`${user}/Other name.pdf`), false);
    });

    it("adds a failed one as a new upload, which is parsed as a re-parse", async () => {
      const user = await newUser();
      const failed = await stored(user, "failed");
      const queued: ParseResumeData[] = [];
      const result = await uploadResume(async (data) => void queued.push(data), user, PDF, "Resume.pdf");
      assert.ok(result.ok);
      assert.deepEqual(
        (await rows(user)).map((r) => [r.id, r.parse_status]),
        [
          [failed, "failed"],
          [result.resumeId, "parsing"],
        ],
      );
      // A re-parse: its Gemini request waits behind first uploads.
      assert.deepEqual(queued, [{ userId: user, resumeId: result.resumeId, reparse: true }]);
    });

    it("refuses a failed one uploaded again once the day's uploads are used up", async () => {
      const user = await newUser();
      for (let i = 0; i < DAILY_PARSES - 1; i++) await stored(user, "ready", `h${i}`, "1 hour", `${i}.pdf`);
      await stored(user, "failed");
      const result = await uploadResume(async () => assert.fail("nothing is queued"), user, PDF, "Resume.pdf");
      assert.deepEqual(result, { ok: false, reason: DAILY_LIMIT });
      assert.equal(await isStored(`${user}/Resume.pdf`), false, "the refused file isn't stored");
    });

    it("adds no row and stores no file for an older parsed one uploaded again", async () => {
      const user = await newUser();
      const id = await stored(user, "ready", PDF_HASH, "2 hours");
      await stored(user, "parsing", "newer", "1 hour", "newer.pdf");
      const result = await uploadResume(async () => assert.fail("nothing is queued"), user, PDF, null);
      assert.deepEqual(result, { ok: true, resumeId: id, status: "ready" });
      assert.equal((await rows(user)).length, 2);
      assert.equal(await isStored(`${user}/resume.pdf`), false);
    });

    it("answers ready for the latest parsed one without parsing it again", async () => {
      const user = await newUser();
      const id = await stored(user, "ready");
      const result = await uploadResume(async () => assert.fail("nothing is queued"), user, PDF, null);
      assert.deepEqual(result, { ok: true, resumeId: id, status: "ready" });
    });
  });

  describe("of a new file", () => {
    it("stores it under the name it was uploaded under, and refuses one past the day's uploads without storing it", async () => {
      const user = await newUser();
      const first = await uploadResume(async () => {}, user, PDF, "C:\\Users\\jo\\Jo Citizen\tRésumé.pdf");
      assert.equal(first.ok && first.status, "parsing");
      assert.ok(await isStored(`${user}/Jo Citizen R=C3=A9sum=C3=A9.pdf`));
      for (let i = 1; i < DAILY_PARSES; i++) {
        assert.equal((await uploadResume(async () => {}, user, new Uint8Array(Buffer.from(`%PDF-1.7\n${i}`)), `${i}.pdf`)).ok, true);
      }
      const sixth = await uploadResume(async () => {}, user, new Uint8Array(Buffer.from("%PDF-1.7\nanother")), "b.pdf");
      assert.deepEqual(sixth, { ok: false, reason: DAILY_LIMIT });
      assert.equal(await isStored(`${user}/b.pdf`), false, "the refused file isn't stored");
      assert.equal((await rows(user)).length, DAILY_PARSES);
    });

    it("names a file uploaded without a name resume, with its type's extension", async () => {
      const user = await newUser();
      await uploadResume(async () => {}, user, PDF, null);
      assert.ok(await isStored(`${user}/resume.pdf`));
    });

    it("takes its row away when the file can't be stored, so it isn't an upload", async () => {
      const user = await newUser();
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input instanceof Request ? input.url : input).includes("/storage/v1/object/resumes/")
          ? Response.json({ statusCode: "500", error: "Internal", message: "storage is down" }, { status: 500 })
          : realFetch(input, init)) as typeof fetch;
      await assert.rejects(uploadResume(async () => assert.fail("nothing is queued"), user, PDF, "a.pdf"), /storage is down/);
      assert.deepEqual(await rows(user), []);
    });
  });
});
