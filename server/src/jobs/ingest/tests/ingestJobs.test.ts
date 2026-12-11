import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import type { AtsJob } from "../../boards/shared/http.js";
import { fillDescriptions, filterJobs, rowsToSave, type Company, type JobRow } from "../ingestJobs.js";
import { settings } from "../../../shared/env.js";

const NOW = Date.parse("2026-11-29T00:00:00Z");

function job(overrides: Partial<AtsJob>): AtsJob {
  return {
    boardJobId: "1",
    title: "Registered Nurse",
    city: null,
    state: null,
    country: "Australia",
    applyUrl: "https://jobs.example.com/1",
    raw: {},
    updatedAt: null,
    metadata: { workMode: null, employmentType: null, postedAt: null },
    ...overrides,
  };
}

describe("filterJobs", () => {
  it("saves the job's metadata, keeping a posting date stored earlier when the board no longer gives one, else when first stored", () => {
    const metadata = { workMode: "hybrid" as const, employmentType: "graduate" as const, postedAt: null };
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", metadata }), job({ boardJobId: "2", city: "Perth", metadata })],
      NOW,
      new Map([["1", { postedAt: "2026-11-20T00:00:00.000Z" }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.work_mode, row.employment_type, row.posted_at]),
      [
        ["1", "hybrid", "graduate", "2026-11-20T00:00:00.000Z"],
        ["2", "hybrid", "graduate", "2026-11-29T00:00:00.000Z"], // no date from the board: dated when first stored
      ],
    );
  });

  it("keeps only located, unique jobs, old ones included", () => {
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney" }),
        job({ boardJobId: "2", country: null }),
        job({ boardJobId: "3", city: "Perth", updatedAt: "2026-10-01T00:00:00Z" }),
        job({ boardJobId: "4", city: "Sydney" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "3"],
    );
  });

  it("drops a job outside Australia or with no link to apply through", () => {
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney" }),
        job({ boardJobId: "2", city: "Auckland", country: null }),
        job({ boardJobId: "3", city: "Perth", applyUrl: null }),
        job({ boardJobId: "4", city: "Hobart", applyUrl: "mailto:jobs@example.com" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1"],
    );
  });

  it("keeps expressions of interest and talent pools like any other posting", () => {
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", title: "Expression of Interest (Blue Collar Electricians)" }),
        job({ boardJobId: "2", title: "Etax Accountants Talent Pool" }),
        job({ boardJobId: "3", title: "Electrician" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2", "3"],
    );
  });

  it("keeps postings in different states apart when neither has a city", () => {
    // Databricks: "Queensland, Australia" and "Australia" are separate Solutions Architect postings.
    const rows = filterJobs("company", [job({ boardJobId: "1", state: "Queensland" }), job({ boardJobId: "2" })], NOW);
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2"],
    );
  });

  it("keeps postings at different sites apart when no city could be read", () => {
    // Anglicare on Workday: the same title at two aged-care homes, neither a known city.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", locationText: "Roden Cutler Lodge, Gordon" }),
        job({ boardJobId: "2", locationText: "Elizabeth Lodge, Rushcutters Bay" }),
        job({ boardJobId: "3", locationText: "Elizabeth Lodge, Rushcutters Bay" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2"],
    );
  });

  it("treats one Greenhouse job posted under different titles as the same job", () => {
    // Ogilvy: "PR Corporate Account Manager" and "Corporate Account Manager" are internal job 4456653005.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", title: "PR Corporate Account Manager", city: "Perth", sharedId: "greenhouse:4456653005" }),
        job({ boardJobId: "2", title: "Corporate Account Manager", city: "Perth", sharedId: "greenhouse:4456653005" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1"],
    );
  });

  it("keeps same-named cities in different states apart", () => {
    // Genuine Parts: "Hamilton, Victoria" and "Hamilton, New South Wales".
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Hamilton", state: "Victoria" }), job({ boardJobId: "2", city: "Hamilton", state: "New South Wales" })],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2"],
    );
  });

  it("keeps sites in one city apart when the board names them", () => {
    // GenesisCare on Workday: "St Leonards, Sydney" and "Campbelltown, Sydney" both read as Sydney.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney", state: "New South Wales", locationText: "St Leonards, Sydney" }),
        job({ boardJobId: "2", city: "Sydney", state: "New South Wales", locationText: "Campbelltown, Sydney" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2"],
    );
  });

  it("treats one Workday requisition listed twice in a fetch as the same job", () => {
    // KION: Trade Assistant JR-0099033 under two paths.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", locationText: "Belrose, NSW, Australia", sharedId: "workday:kiongroup:JR-0099033" }),
        job({ boardJobId: "2", locationText: "Belrose, NSW, Australia", sharedId: "workday:kiongroup:JR-0099033" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1"],
    );
  });

  it("keeps a job the board gives no date for while it's listed, dated when first stored", () => {
    // BambooHR's list has no dates.
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "old", city: "Sydney" }), job({ boardJobId: "new", city: "Hobart" })],
      NOW,
      new Map([["old", { postedAt: new Date(NOW - 40 * day).toISOString() }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["old", "new"],
    );
    assert.deepEqual(
      rows.map((row) => row.posted_at),
      [new Date(NOW - 40 * day).toISOString(), new Date(NOW).toISOString()],
    );
  });

  it("keeps an undated job's row and date across nights instead of dropping and re-adding it", () => {
    const day = 24 * 60 * 60 * 1000;
    let stored = new Map<string, { postedAt: string }>();
    const dates: string[] = [];
    for (let night = 0; night <= 25; night++) {
      const rows = filterJobs("company", [job({ boardJobId: "listed", city: "Sydney" })], NOW + night * day, stored as never);
      dates.push(rows[0]?.posted_at ?? "dropped");
      // Ingestion deletes what filterJobs drops, so tomorrow's stored dates are today's rows.
      stored = new Map(rows.map((row) => [row.board_job_id, { postedAt: row.posted_at }]));
    }
    assert.deepEqual(new Set(dates), new Set([new Date(NOW).toISOString()]));
  });

  it("keeps a stored date over the board's later updated date, so the job doesn't move while it's listed", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", updatedAt: new Date(NOW - day).toISOString() })],
      NOW,
      new Map([["1", { postedAt: new Date(NOW - 30 * day).toISOString() }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.posted_at]),
      [["1", new Date(NOW - 30 * day).toISOString()]],
    );
  });

  it("keeps every listed job however old the board dates it", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Laverton", updatedAt: new Date(NOW - 20 * day).toISOString() }),
        job({ boardJobId: "2", city: "Laverton", title: "Other", updatedAt: new Date(NOW - 21 * day).toISOString() }),
        job({ boardJobId: "3", city: "Laverton", title: "Ancient", updatedAt: new Date(NOW - 400 * day).toISOString() }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2", "3"],
    );
    assert.equal(rows[2]!.posted_at, new Date(NOW - 400 * day).toISOString());
  });

  it("keeps the stored description of a job whose listing has none", () => {
    // Workday and BambooHR descriptions are fetched from each job's own page, so the nightly listing mustn't wipe them.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney", raw: { title: "Nurse" } }),
        job({ boardJobId: "2", city: "Perth", raw: { title: "Nurse", description: "<p>fresh</p>" } }),
        job({ boardJobId: "3", city: "Hobart", raw: { title: "Nurse" } }),
      ],
      NOW,
      new Map([
        ["1", { description: "<p>stored</p>" }],
        ["2", { description: "<p>stale</p>" }],
      ]) as never,
    );
    assert.deepEqual(
      rows.map((row) => row.raw_data),
      [{ title: "Nurse", description: "<p>stored</p>" }, { title: "Nurse", description: "<p>fresh</p>" }, { title: "Nurse" }],
    );
  });
});

describe("rowsToSave", () => {
  const rows = () => filterJobs("company", [job({ boardJobId: "1", city: "Sydney" }), job({ boardJobId: "2", city: "Perth" })], NOW);

  it("saves new jobs, and skips the ones saved unchanged last time", () => {
    const first = rowsToSave(rows(), new Map());
    assert.deepEqual(
      first.map((r) => r.board_job_id),
      ["1", "2"],
    );
    const stored = new Map(
      first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, contentHash: r.content_hash! }]),
    );
    assert.deepEqual(rowsToSave(rows(), stored as never), []);
  });

  it("saves a job when anything about it changed", () => {
    const first = rowsToSave(rows(), new Map());
    const stored = new Map(
      first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, contentHash: r.content_hash! }]),
    );
    const next = rows();
    next[1]!.raw_data = { description: "edited" };
    assert.deepEqual(
      rowsToSave(next, stored as never).map((r) => r.board_job_id),
      ["2"],
    );
  });

  it("saves every job again once the rules that read jobs change", () => {
    // A hash saved before READ_VERSION covered only the fetched job.
    const older = new Map(
      rows().map((r) => {
        const { content_hash: _, ...content } = r;
        const hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
        return [r.board_job_id, { duplicateKey: r.duplicate_key, contentHash: hash }];
      }),
    );
    assert.equal(rowsToSave(rows(), older as never).length, 2);
  });
});

describe("fillDescriptions", () => {
  const company = { id: "c1", job_board: "workday", company_board_id: "acme.wd3/careers", name: "Acme" } as Company;
  const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ board_job_id: `/job/j${i}`, raw_data: {} }) as unknown as JobRow);
  const realFetch = globalThis.fetch;
  const quiet = [console.log, console.warn];
  const saved = [settings.boardPageIntervalMs, settings.boardRequestRetries];
  before(() => {
    [settings.boardPageIntervalMs, settings.boardRequestRetries] = [0, 0];
    console.log = console.warn = () => {};
  });
  after(() => {
    [settings.boardPageIntervalMs, settings.boardRequestRetries] = saved as [number, number];
    [console.log, console.warn] = quiet;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("stops for the night once a host refuses five in a row, leaving the rest for the next night", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(String(url).split("/").at(-1)!);
      return new Response("", { status: 429 });
    }) as typeof fetch;
    await fillDescriptions(company, "workday", rowsOf(20));
    assert.deepEqual(asked, ["j0", "j1", "j2", "j3", "j4"]);
  });

  it("keeps going past refusals that aren't in a row", async () => {
    const rows = rowsOf(8);
    let n = 0;
    globalThis.fetch = (async () =>
      ++n % 5 === 0
        ? Response.json({ jobPostingInfo: { jobDescription: "<p>Ad</p>" } })
        : new Response("", { status: 503 })) as typeof fetch;
    await fillDescriptions(company, "workday", rows);
    assert.equal(n, 8);
    assert.deepEqual(
      rows.map((r) => r.raw_data.description ?? null),
      [null, null, null, null, "<p>Ad</p>", null, null, null],
    );
  });
});
