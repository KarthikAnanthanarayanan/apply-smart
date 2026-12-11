import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { AtsJob } from "../../boards/shared/http.js";
import {
  companyHost,
  fillDescriptions,
  fillFromAd,
  filterJobs,
  rowsToSave,
  syncCompanyName,
  syncConcurrency,
  withBoardTurn,
  type Company,
  type JobRow,
} from "../ingestJobs.js";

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
  it("saves the job's metadata, keeping a posting date stored earlier when the board no longer gives one", () => {
    const metadata = { workMode: "hybrid" as const, employmentType: "graduate" as const, postedAt: null };
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", metadata }), job({ boardJobId: "2", city: "Perth", metadata })],
      NOW,
      new Map(),
      new Map(),
      new Map([["1", "2026-11-20T00:00:00.000Z"]]),
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.work_mode, row.employment_type, row.posted_at]),
      [
        ["1", "hybrid", "graduate", "2026-11-20T00:00:00.000Z"],
        ["2", "hybrid", "graduate", null],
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
    const rows = filterJobs("company", [
      job({ boardJobId: "1", city: "Sydney" }),
      job({ boardJobId: "2", city: "Auckland", country: null }),
      job({ boardJobId: "3", city: "Perth", applyUrl: null }),
      job({ boardJobId: "4", city: "Hobart", applyUrl: "mailto:jobs@example.com" }),
    ]);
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
      new Map([["old", new Date(NOW - 40 * day).toISOString()]]),
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["old", "new"],
    );
    assert.deepEqual(
      rows.map((row) => row.last_updated),
      [new Date(NOW - 40 * day).toISOString(), new Date(NOW).toISOString()],
    );
  });

  it("keeps an undated job's row and date across nights instead of dropping and re-adding it", () => {
    const day = 24 * 60 * 60 * 1000;
    let stored = new Map<string, string>();
    const dates: string[] = [];
    for (let night = 0; night <= 25; night++) {
      const rows = filterJobs("company", [job({ boardJobId: "listed", city: "Sydney" })], NOW + night * day, stored);
      dates.push(rows[0]?.last_updated ?? "dropped");
      // Ingestion deletes what filterJobs drops, so tomorrow's stored dates are today's rows.
      stored = new Map(rows.map((row) => [row.board_job_id, row.last_updated]));
    }
    assert.deepEqual(new Set(dates), new Set([new Date(NOW).toISOString()]));
  });

  it("dates a job by the board before the stored date", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", updatedAt: new Date(NOW - day).toISOString() })],
      NOW,
      new Map([["1", new Date(NOW - 30 * day).toISOString()]]),
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.last_updated]),
      [["1", new Date(NOW - day).toISOString()]],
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
    assert.equal(rows[2]!.last_updated, new Date(NOW - 400 * day).toISOString());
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
      new Map(),
      new Map([
        ["1", "<p>stored</p>"],
        ["2", "<p>stale</p>"],
      ]),
    );
    assert.deepEqual(
      rows.map((row) => row.raw_data),
      [{ title: "Nurse", description: "<p>stored</p>" }, { title: "Nurse", description: "<p>fresh</p>" }, { title: "Nurse" }],
    );
  });
});

describe("fillFromAd", () => {
  it("fills what the board left empty from an ad fetched after its list, and keeps what it gave", () => {
    const row = {
      raw_data: { description: "A permanent full-time position with hybrid working arrangements." },
      work_mode: null as string | null,
      employment_type: "graduate" as string | null,
    };
    fillFromAd(row);
    assert.equal(row.work_mode, "hybrid");
    assert.equal(row.employment_type, "graduate");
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
      first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: r.content_hash! }]),
    );
    assert.deepEqual(rowsToSave(rows(), stored as never), []);
  });

  it("saves a job when anything about it changed", () => {
    const first = rowsToSave(rows(), new Map());
    const stored = new Map(
      first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: r.content_hash! }]),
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
        return [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: hash }];
      }),
    );
    assert.equal(rowsToSave(rows(), older as never).length, 2);
  });
});

describe("companyHost", () => {
  it("gives a Workday tenant's sites one host, and BambooHR and Teamtailor companies their own", () => {
    assert.equal(companyHost("workday", "CBA.wd3/Private_Ad"), companyHost("workday", "cba.wd3/CommBank_Careers"));
    assert.notEqual(companyHost("workday", "cba.wd3/a"), companyHost("workday", "uq.wd3/a"));
    assert.notEqual(companyHost("bamboohr", "acme"), companyHost("bamboohr", "other"));
    assert.equal(companyHost("smartrecruiters", "acme"), companyHost("smartrecruiters", "other"));
    assert.equal(companyHost("rippling", "acme"), companyHost("rippling", "other"));
    assert.equal(companyHost("jobadder", "1/acme"), companyHost("jobadder", "2/other"));
    assert.equal(companyHost("greenhouse", "acme"), companyHost("greenhouse", "other"));
    assert.equal(companyHost("lever", "eu/acme"), companyHost("lever", "eu/other"));
    assert.notEqual(companyHost("lever", "eu/acme"), companyHost("lever", "acme"));
  });
});

describe("syncConcurrency", () => {
  it("syncs as many of a board's companies at once as BOARD_CONCURRENCY says, at most SYNC_CONCURRENCY_MAX", () => {
    assert.equal(syncConcurrency("workday", null), 5);
    assert.equal(syncConcurrency("greenhouse", null), 1);
    assert.equal(syncConcurrency("workday", 2), 2);
    assert.equal(syncConcurrency("greenhouse", 2), 1);
  });
});

describe("withBoardTurn", () => {
  it("runs one company per host at a time, in order, and other hosts alongside", async () => {
    const events: string[] = [];
    let releaseA1 = () => {};
    await Promise.all([
      withBoardTurn("workday", "a.wd3/1", async () => {
        events.push("a1");
        await new Promise<void>((resolve) => (releaseA1 = resolve));
      }),
      withBoardTurn("workday", "a.wd3/2", async () => events.push("a2")),
      withBoardTurn("workday", "b.wd3/1", async () => (events.push("b1"), releaseA1())),
    ]);
    assert.deepEqual(events, ["a1", "b1", "a2"]);
  });

  it("runs no more of a board's companies at once than syncConcurrency, even on different hosts", async () => {
    process.env.SYNC_CONCURRENCY_MAX = "1";
    const events: string[] = [];
    await Promise.all([
      withBoardTurn("bamboohr", "acme", async () => {
        events.push("acme start");
        await new Promise((resolve) => setTimeout(resolve, 1_200)); // past the next start's 1s gap
        events.push("acme end");
      }),
      withBoardTurn("bamboohr", "other", async () => events.push("other start")),
    ]);
    delete process.env.SYNC_CONCURRENCY_MAX;
    assert.deepEqual(events, ["acme start", "acme end", "other start"]);
  });

  it("goes on to the next run on a host when one fails", async () => {
    const failed = withBoardTurn("greenhouse", "acme", async () => {
      throw new Error("boom");
    });
    const next = withBoardTurn("greenhouse", "other", async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });
});

describe("syncCompanyName", () => {
  const company = { id: "c1", name: "bellroy", job_board: "greenhouse" as const, company_board_id: "bellroy" };
  const fetched = (companyName?: string) => ({ ok: true as const, jobs: [], ...(companyName ? { companyName } : {}) });

  it("replaces a placeholder name with the board's, on the company and its jobs", async () => {
    const renames: [string, string][] = [];
    const result = await syncCompanyName(company, fetched("Bellroy"), async (id, name) => {
      renames.push([id, name]);
      return null;
    });
    assert.deepEqual(result, { name: "Bellroy", error: null });
    assert.deepEqual(renames, [["c1", "Bellroy"]]);
  });

  it("leaves a corrected name alone", async () => {
    const result = await syncCompanyName({ ...company, name: "Bellroy Australia" }, fetched("Bellroy"), async () => assert.fail("renamed"));
    assert.deepEqual(result, { name: "Bellroy Australia", error: null });
  });

  it("leaves the name alone when the board gives the same name or none", async () => {
    const rename = async () => assert.fail("renamed");
    assert.deepEqual(await syncCompanyName({ ...company, name: "Bellroy" }, fetched("Bellroy"), rename), { name: "Bellroy", error: null });
    assert.deepEqual(await syncCompanyName(company, fetched(), rename), { name: "bellroy", error: null });
  });

  it("keeps the old name, and says so, when renaming fails", async () => {
    const result = await syncCompanyName(company, fetched("Bellroy"), async () => "permission denied");
    assert.deepEqual(result, { name: "bellroy", error: 'renaming to "Bellroy" failed: permission denied' });
  });
});

describe("fillDescriptions", () => {
  const company = { id: "c1", job_board: "workday", company_board_id: "acme.wd3/careers", name: "Acme" } as Company;
  const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ board_job_id: `j${i}`, raw_data: {} }) as unknown as JobRow);

  it("stops for the night once a host refuses five in a row, leaving the rest for the next night", async () => {
    const asked: string[] = [];
    const quiet = [console.log, console.warn];
    console.log = console.warn = () => {};
    try {
      await fillDescriptions(
        company,
        "workday",
        rowsOf(20),
        async (_board, _id, jobId) => {
          asked.push(jobId);
          return { ok: false, reason: "HTTP 429", status: 429 };
        },
        async () => {},
      );
    } finally {
      [console.log, console.warn] = quiet;
    }
    assert.deepEqual(asked, ["j0", "j1", "j2", "j3", "j4"]);
  });

  it("keeps going past refusals that aren't in a row", async () => {
    const rows = rowsOf(8);
    let n = 0;
    const quiet = [console.log, console.warn];
    console.log = console.warn = () => {};
    try {
      await fillDescriptions(
        company,
        "workday",
        rows,
        async () => (++n % 5 === 0 ? { ok: true, description: "<p>Ad</p>" } : { ok: false, reason: "HTTP 503", status: 503 }),
        async () => {},
      );
    } finally {
      [console.log, console.warn] = quiet;
    }
    assert.equal(n, 8);
    assert.deepEqual(
      rows.map((r) => r.raw_data.description ?? null),
      [null, null, null, null, "<p>Ad</p>", null, null, null],
    );
  });
});
