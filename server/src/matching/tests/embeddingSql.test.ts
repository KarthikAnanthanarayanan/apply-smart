import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { normaliseTitle } from "../../../../database/queries/titles.js";

const { DATABASE_URL } = process.env;

// A unit vector at this cosine similarity to the first axis, in the vector(768) text form.
function at(similarity: number, axis = 1): string {
  const values = new Array<number>(768).fill(0);
  values[0] = similarity;
  values[axis] = Math.sqrt(1 - similarity ** 2);
  return `[${values.join(",")}]`;
}

// Runs the embedding-matching SQL from migrations 0063 and 0070 inside a transaction that is rolled back. The tests of
// 0070's functions skip on a database it hasn't been applied to yet.
describe("embedding matching SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  const tag = user.slice(0, 8);
  let company: string;

  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
  async function custom(title: string, embedding: string): Promise<void> {
    await q("insert into custom_titles (title, embedding) values ($1, $2)", [title, embedding]);
  }
  // A job with this title, given this embedding for its normalised title when no job had one to copy.
  async function job(title: string, embedding?: string): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into jobs (id, company_id, company_name, board_job_id, duplicate_key, title, raw_data)
       values ($1::uuid, $2, 'Acme', $1::text, $1::text, $3, '{}')`,
      [id, company, title],
    );
    if (embedding) await q("select save_job_title_embeddings($1, $2)", [[normaliseTitle(title)], [embedding]]);
    return id;
  }
  const embeddingOf = async (id: string) => (await q("select title_embedding::text as e from jobs where id = $1", [id])).rows[0].e;
  let migrated = false; // 0070 is applied
  let signalsMigrated = false; // 0080 is applied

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
    migrated =
      (await q("select 1 from information_schema.columns where table_name = 'jobs' and column_name = 'content_embedding'")).rowCount === 1;
    signalsMigrated =
      (await q("select 1 from information_schema.columns where table_name = 'jobs' and column_name = 'summary_embedding'")).rowCount === 1;
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  it("normalises a title as normaliseTitle does", async () => {
    for (const title of [
      "  Senior\t\tData   Analyst \n",
      "ÉCOLE Nurse",
      "A\u00a0B",
      "x\u2003y",
      "a\u202fb",
      "a\u0085b",
      "\tchef",
      "Lead  -  Engineer (VIC)",
    ]) {
      const { rows } = await q("select normalise_title($1) as t", [title]);
      assert.equal(rows[0].t, normaliseTitle(title), JSON.stringify(title));
    }
  });

  it("treats exactly the characters this database's \\s matches as whitespace, as normaliseTitle does", async () => {
    const { rows } = await q("select c from generate_series(1, 65533) c where c not between 55296 and 57343 and chr(c) ~ '\\s' order by c");
    const database = rows.map((row) => row.c as number);
    const ours = Array.from({ length: 65533 }, (_, i) => i + 1).filter(
      (c) => (c < 55296 || c > 57343) && normaliseTitle(`a${String.fromCharCode(c)}b`) === "a b",
    );
    assert.deepEqual(ours, database);
  });

  it("gives a new job the embedding of a job with its normalised title, and embeds a title no job has once for all", async () => {
    const first = await job(`Copied ${tag}`, at(0.9));
    const copy = await job(`  copied   ${tag.toUpperCase()} `);
    assert.notEqual(await embeddingOf(first), null);
    assert.equal(await embeddingOf(copy), await embeddingOf(first));

    const fresh = await job(`Fresh ${tag}`);
    const twin = await job(`fresh  ${tag}`);
    assert.equal(await embeddingOf(fresh), null);
    const listed = (await q("select title from unembedded_job_titles($1)", [[`fresh ${tag}`, `copied ${tag}`]])).rows;
    assert.deepEqual(listed, [{ title: `fresh ${tag}` }]);
    assert.equal((await q("select save_job_title_embeddings($1, $2) as n", [[`fresh ${tag}`], [at(0.8)]])).rows[0].n, 2);
    assert.notEqual(await embeddingOf(fresh), null);
    assert.equal(await embeddingOf(twin), await embeddingOf(fresh));
  });

  it("keeps a job's embedding when its title changes only in case or spacing, and swaps it when the title changes", async () => {
    const id = await job(`Steady ${tag}`, at(0.7));
    const before = await embeddingOf(id);
    await q("update jobs set title = $2 where id = $1", [id, `STEADY  ${tag}`]);
    assert.equal(await embeddingOf(id), before);
    const other = await job(`Moved ${tag}`, at(0.3, 9));
    await q("update jobs set title = $2 where id = $1", [id, `moved ${tag}`]);
    assert.equal(await embeddingOf(id), await embeddingOf(other));
    await q("update jobs set title = $2 where id = $1", [id, `Nobody has ${tag}`]);
    assert.equal(await embeddingOf(id), null);
  });

  it("keeps custom_titles to normalised titles", async () => {
    await custom(`analyst ${tag}`, at(0.5));
    await assert.rejects(q("savepoint s").then(() => custom(`Analyst ${tag}`, at(0.5))));
    await q("rollback to savepoint s");
  });

  it("finds every job at the cut-off and at least the nearest few, nearest first, saying which the user has a match for", async (t) => {
    if (!migrated) return t.skip("migration 0070 isn't applied");
    const role = `role ${tag}`;
    await custom(role, at(1));
    const ids: Record<string, string> = {};
    for (const [key, similarity] of [
      ["close", 0.95],
      ["matched", 0.9],
      ["near", 0.8],
      ["edge", 0.65],
      ["far", 0.5],
    ] as const)
      ids[key] = await job(`${key} ${tag}`, at(similarity, 2));
    await q("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 50)", [user, ids.matched]);
    const ours = async (userId: string, cutoff: number, least: number) =>
      (await q("select id, similarity, graded from title_candidates($1, $2, $3, $4)", [userId, role, cutoff, least])).rows.filter((row) =>
        Object.values(ids).includes(row.id),
      );

    // Every job at 0.75 or more, however few the least asked for, the one the user has a match for included.
    const atCutoff = await ours(user, 0.75, 1);
    assert.deepEqual(
      atCutoff.map((row) => [row.id, row.graded]),
      [
        [ids.close, false],
        [ids.matched, true],
        [ids.near, false],
      ],
    );
    assert.ok(Math.abs(atCutoff[0].similarity - 0.95) < 1e-4);
    // At least the least nearest, whatever their similarity.
    assert.deepEqual(
      (await ours(user, 0.99, 50)).map((row) => row.id),
      [ids.close, ids.matched, ids.near, ids.edge, ids.far],
    );
    // For another user, the job is ungraded.
    assert.equal((await ours(other, 0.75, 1)).find((row) => row.id === ids.matched)?.graded, false);
    // Nothing for a title custom_titles hasn't got.
    assert.equal((await q("select count(*)::int as n from title_candidates($1, $2, 0, 10)", [user, `unembedded ${tag}`])).rows[0].n, 0);
  });

  it("deletes only the matches nearest a removed title, keeping applied ones and those a remaining title reaches", async () => {
    const removed = `removed ${tag}`;
    const kept = `kept ${tag}`;
    // A unit vector with these components, by axis.
    const vector = (parts: Record<number, number>) => {
      const values = new Array<number>(768).fill(0);
      for (const [axis, value] of Object.entries(parts)) values[Number(axis)] = value;
      return `[${values.join(",")}]`;
    };
    // A user of its own: the earlier tests' matches are nearest titles like these.
    const owner = randomUUID();
    await q("insert into auth.users (id, email) values ($1, $2)", [owner, `${owner}@example.test`]);
    await q("insert into profiles (id) values ($1)", [owner]);
    await custom(removed, at(1));
    await custom(kept, at(0.5, 3));
    const reached = await job(`reached ${tag}`, at(0.9, 3)); // 0.9 to removed, 0.83 to kept
    const alone = await job(`alone ${tag}`, at(0.9, 5)); // 0.9 to removed, 0.45 to kept
    const applied = await job(`applied ${tag}`, at(0.9, 6));
    const otherTitle = await job(`other ${tag}`, vector({ 3: 0.6, 9: 0.8 })); // 0 to removed, 0.52 to kept
    await q(
      `insert into job_matches (user_id, job_id, match_score, applied_at) values
       ($1, $2, 70, null), ($1, $3, 70, null), ($1, $4, 70, now()), ($1, $5, 70, null)`,
      [owner, reached, alone, applied, otherTitle],
    );

    const { rows } = await q("select remove_title_matches($1, $2, $3, 0.75) as n", [owner, [removed], [kept]]);
    assert.equal(rows[0].n, 1);
    const left = new Set((await q("select job_id from job_matches where user_id = $1", [owner])).rows.map((row) => row.job_id));
    assert.equal(left.has(alone), false, "a job nearest the removed title that no remaining title reaches is deleted");
    assert.ok(left.has(reached), "a job a remaining title reaches at the cutoff stays");
    assert.ok(left.has(applied), "an applied job stays in Clicked");
    assert.ok(left.has(otherTitle), "a job nearest a remaining title stays, however far");
  });

  it("works out each job's title fit, nearest title, profile fit and facts for a user", async (t) => {
    if (!migrated) return t.skip("migration 0070 isn't applied");
    const fitUser = randomUUID();
    await q("insert into auth.users (id, email) values ($1, $2)", [fitUser, `${fitUser}@example.test`]);
    await q("insert into profiles (id, wanted_roles, profile_embedding) values ($1, $2, $3)", [
      fitUser,
      [`Fit Near ${tag}`, `Fit Far ${tag}`],
      at(1),
    ]);
    await custom(`fit near ${tag}`, at(1));
    await custom(`fit far ${tag}`, at(0.2, 9));
    const withContent = await job(`fit job ${tag}`, at(0.9, 2));
    await q("update jobs set content_embedding = $2, raw_data = $3 where id = $1", [
      withContent,
      at(0.7, 3),
      { facts: { seniority: "senior" } },
    ]);
    const withoutContent = await job(`fit bare ${tag}`, at(0.6, 4));
    const unembedded = await job(`fit unembedded ${tag}`);
    const fits = (await q("select * from match_fits($1, $2)", [fitUser, [withContent, withoutContent, unembedded]])).rows;
    const byJob = new Map(fits.map((row) => [row.job_id, row]));
    assert.equal(byJob.size, 2, "a job without a title embedding is left out");
    const fit = byJob.get(withContent);
    assert.ok(Math.abs(fit.title_fit - 0.9) < 1e-4);
    assert.equal(fit.matched_title, `fit near ${tag}`);
    assert.ok(Math.abs(fit.profile_fit - 0.7) < 1e-4);
    assert.deepEqual(fit.facts, { seniority: "senior" });
    assert.equal(byJob.get(withoutContent).profile_fit, null);
  });

  it("shares one content embedding among jobs with the same content key, and lists the keys still without one", async (t) => {
    if (!migrated) return t.skip("migration 0070 isn't applied");
    const key = `key ${tag}`;
    const first = await job(`content a ${tag}`);
    await q("update jobs set raw_data = $2 where id = $1", [first, { content_key: key, descriptionPlain: "Duties" }]);
    const unembedded = (await q("select content_key, title from unembedded_job_contents($1)", [[key]])).rows;
    assert.deepEqual(unembedded, [{ content_key: key, title: `content a ${tag}` }]);
    assert.equal((await q("select save_job_content_embeddings($1, $2) as n", [[key], [at(0.5)]])).rows[0].n, 1);
    assert.equal((await q("select count(*)::int as n from unembedded_job_contents($1)", [[key]])).rows[0].n, 0);

    // A job saved later with the key takes the embedding; one whose key changes loses it until it's embedded.
    const second = await job(`content b ${tag}`);
    await q("update jobs set raw_data = $2 where id = $1", [second, { content_key: key }]);
    const contentOf = async (id: string) => (await q("select content_embedding::text as e from jobs where id = $1", [id])).rows[0].e;
    assert.equal(await contentOf(second), await contentOf(first));
    await q("update jobs set raw_data = $2 where id = $1", [second, { content_key: `other ${key}` }]);
    assert.equal(await contentOf(second), null);
    await q("update jobs set raw_data = $2 where id = $1", [first, { content_key: key, descriptionPlain: "Duties", facts: {} }]);
    assert.notEqual(await contentOf(first), null, "a save that keeps the key keeps the embedding");
  });

  it("reads a job's title words, field and seniority from its board data, as columns", async (t) => {
    if (!signalsMigrated) return t.skip("migration 0080 isn't applied");
    const id = await job(`signals ${tag}`);
    await q("update jobs set raw_data = $2 where id = $1", [
      id,
      { title_words: ["registered", "nurse"], title_field: "health", facts: { seniority: "graduate" } },
    ]);
    const row = (await q("select title_words, title_field, seniority from jobs where id = $1", [id])).rows[0];
    assert.deepEqual(row, { title_words: ["registered", "nurse"], title_field: "health", seniority: "graduate" });
    await q("update jobs set raw_data = $2 where id = $1", [id, { title_words: "not a list" }]);
    assert.deepEqual((await q("select title_words, title_field, seniority from jobs where id = $1", [id])).rows[0], {
      title_words: null,
      title_field: null,
      seniority: null,
    });
  });

  it("shares one summary embedding among jobs with the same summary, keeping its first 128 dimensions", async (t) => {
    if (!signalsMigrated) return t.skip("migration 0080 isn't applied");
    const summary = `Role: summary ${tag}. Field: other. Level: any. Must-haves: none.`;
    const first = await job(`summary a ${tag}`);
    await q("update jobs set raw_data = $2 where id = $1", [first, { summary }]);
    assert.deepEqual((await q("select summary from unembedded_job_summaries($1)", [[summary]])).rows, [{ summary }]);
    const embedding = `[${Array.from({ length: 128 }, (_, k) => (k === 0 ? 1 : 0)).join(",")}]`;
    assert.equal((await q("select save_job_summary_embeddings($1, $2) as n", [[summary], [embedding]])).rows[0].n, 1);
    assert.equal((await q("select count(*)::int as n from unembedded_job_summaries($1)", [[summary]])).rows[0].n, 0);
    const summaryOf = async (id: string) => (await q("select summary_embedding::text as e from jobs where id = $1", [id])).rows[0].e;
    assert.equal(await summaryOf(first), embedding);

    // A job saved later with the summary takes the embedding; one whose summary changes loses it until it's embedded.
    const second = await job(`summary b ${tag}`);
    await q("update jobs set raw_data = $2 where id = $1", [second, { summary }]);
    assert.equal(await summaryOf(second), embedding);
    await q("update jobs set raw_data = $2 where id = $1", [second, { summary: `${summary} changed` }]);
    assert.equal(await summaryOf(second), null);
    await q("update jobs set raw_data = $2 where id = $1", [first, { summary, facts: {} }]);
    assert.equal(await summaryOf(first), embedding, "a save that keeps the summary keeps the embedding");
  });
});
