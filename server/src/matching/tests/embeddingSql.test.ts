import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
import pg from "pg";
import { normaliseTitle } from "../../../../database/queries/titles.js";

dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env"), quiet: true });
const { DATABASE_URL } = process.env;

// A unit vector at this cosine similarity to the first axis, in the vector(768) text form.
function at(similarity: number, axis = 1): string {
  const values = new Array<number>(768).fill(0);
  values[0] = similarity;
  values[axis] = Math.sqrt(1 - similarity ** 2);
  return `[${values.join(",")}]`;
}

// Runs the embedding-matching SQL from migration 0063 inside a transaction that is rolled back.
describe("embedding matching SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  const tag = user.slice(0, 8);
  let company: string;

  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
  async function cache(title: string, embedding: string): Promise<void> {
    await q("insert into titles (title, embedding) values ($1, $2) on conflict (title) do update set embedding = excluded.embedding", [
      title,
      embedding,
    ]);
  }
  async function job(title: string): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, raw_data)
       values ($1::uuid, $2, 'Acme', $1::text, $1::text, $3, '{}')`,
      [id, company, title],
    );
    return id;
  }
  const embeddingOf = async (id: string) => (await q("select title_embedding::text as e from jobs where id = $1", [id])).rows[0].e;

  before(async () => {
    await client.connect();
    await q("begin");
    for (const id of [user, other]) {
      await q("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await q("insert into profiles (id) values ($1)", [id]);
    }
    company = (
      await q("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [`test-${tag}`])
    ).rows[0].id;
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  it("normalises a title as normaliseTitle does", async () => {
    for (const title of ["  Senior\t\tData   Analyst \n", "ÉCOLE Nurse", "A B", "chef", "Lead  -  Engineer (VIC)"]) {
      const { rows } = await q("select normalise_title($1) as t", [title]);
      assert.equal(rows[0].t, normaliseTitle(title), JSON.stringify(title));
    }
  });

  it("gives a stored job its title's cached embedding, and every job a title embedded later", async () => {
    await cache(`cached ${tag}`, at(0.9));
    const cached = await job(`  Cached   ${tag.toUpperCase()} `);
    const stored = (await q("select embedding::text as e from titles where title = $1", [`cached ${tag}`])).rows[0].e;
    assert.equal(await embeddingOf(cached), stored);

    const later = await job(`Later ${tag}`);
    const twin = await job(`later  ${tag}`);
    assert.equal(await embeddingOf(later), null);
    await cache(`later ${tag}`, at(0.8));
    assert.notEqual(await embeddingOf(later), null);
    assert.equal(await embeddingOf(later), await embeddingOf(twin));
  });

  it("fills jobs left without their title's embedding", async () => {
    await cache(`refill ${tag}`, at(0.7));
    const id = await job(`Refill ${tag}`);
    await q("update jobs set title_embedding = null where id = $1", [id]);
    assert.ok((await q("select fill_job_title_embeddings() as n")).rows[0].n >= 1);
    assert.notEqual(await embeddingOf(id), null);
  });

  it("finds a title's nearest jobs the user has no match for, at least the floor similar, nearest first", async () => {
    const role = `role ${tag}`;
    await cache(role, at(1));
    const ids: Record<string, string> = {};
    for (const [key, similarity] of [
      ["close", 0.95],
      ["near", 0.8],
      ["edge", 0.65],
      ["far", 0.5],
      ["matched", 0.9],
    ] as const) {
      await cache(`${key} ${tag}`, at(similarity, 2));
      ids[key] = await job(`${key} ${tag}`);
    }
    await q("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 50)", [user, ids.matched]);

    const found = (await q("select id, similarity from title_candidates($1, $2, 0.6, 10)", [user, role])).rows;
    const ours = found.filter((row) => Object.values(ids).includes(row.id));
    assert.deepEqual(
      ours.map((row) => row.id),
      [ids.close, ids.near, ids.edge],
    );
    assert.ok(Math.abs(ours[0].similarity - 0.95) < 1e-4);
    assert.ok(found.every((row) => row.similarity >= 0.6));
    // Another user still gets the job this one has.
    const theirs = (await q("select id from title_candidates($1, $2, 0.6, 10)", [other, role])).rows.map((row) => row.id);
    assert.ok(theirs.includes(ids.matched));
    // Up to the limit, and nothing for a title not embedded.
    assert.equal((await q("select count(*)::int as n from title_candidates($1, $2, 0.6, 1)", [user, role])).rows[0].n, 1);
    assert.equal((await q("select count(*)::int as n from title_candidates($1, $2, 0, 10)", [user, `unembedded ${tag}`])).rows[0].n, 0);
  });

  it("deletes only a removed title's matches, keeping applied ones and moving those a remaining title reaches", async () => {
    const removed = `removed ${tag}`;
    const kept = `kept ${tag}`;
    await cache(removed, at(1));
    await cache(kept, at(0.0001, 3)); // nearly orthogonal to removed, along axis 3
    const reachedEmbedding = (() => {
      const values = new Array<number>(768).fill(0);
      values[3] = 0.9;
      values[4] = Math.sqrt(1 - 0.81);
      return `[${values.join(",")}]`;
    })();
    await cache(`reached ${tag}`, reachedEmbedding);
    await cache(`alone ${tag}`, at(0.9, 5));
    await cache(`applied ${tag}`, at(0.9, 6));
    await cache(`other ${tag}`, at(0.9, 7));
    const reached = await job(`reached ${tag}`);
    const alone = await job(`alone ${tag}`);
    const applied = await job(`applied ${tag}`);
    const otherTitle = await job(`other ${tag}`);
    await q(
      `insert into job_matches (user_id, job_id, match_score, matched_title, applied_at) values
       ($1, $2, 70, $6, null), ($1, $3, 70, $6, null), ($1, $4, 70, $6, now()), ($1, $5, 70, $7, null)`,
      [user, reached, alone, applied, otherTitle, removed, kept],
    );

    const { rows } = await q("select remove_title_matches($1, $2, $3, 0.75) as n", [user, [removed], [kept]]);
    assert.equal(rows[0].n, 1);
    const left = new Map(
      (await q("select job_id, matched_title from job_matches where user_id = $1", [user])).rows.map((row) => [
        row.job_id,
        row.matched_title,
      ]),
    );
    assert.equal(left.has(alone), false, "a job only the removed title found is deleted");
    assert.equal(left.get(reached), kept, "a job a remaining title reaches moves to it");
    assert.equal(left.get(applied), removed, "an applied job stays in Clicked");
    assert.equal(left.get(otherTitle), kept, "another title's match is untouched");
  });

  it("lists stale matches with the title that found them, and fills a match's title from its user's nearest", async () => {
    await q("update profiles set profile_hash = 'new', wanted_roles = $2 where id = $1", [other, ["Fill Near", "Fill Far"]]);
    await cache("fill near", at(1));
    await cache("fill far", at(0.1, 8));
    await cache(`fill job ${tag}`, at(0.9, 2));
    const id = await job(`fill job ${tag}`);
    await q("insert into job_matches (user_id, job_id, match_score, profile_hash, matched_title) values ($1, $2, 60, 'old', null)", [
      other,
      id,
    ]);

    assert.ok((await q("select fill_matched_titles() as n")).rows[0].n >= 1);
    const stale = (await q("select id, matched_title from stale_matches($1, 10)", [other])).rows;
    assert.deepEqual(stale, [{ id, matched_title: "fill near" }]);
  });
});
