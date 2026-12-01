import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AtsJob } from "../../boards/shared/http.js";
import { companyHost, filterJobs, rowsToSave, syncCompanyName, withHostLock } from "../ingestJobs.js";

const NOW = Date.parse("2026-11-29T00:00:00Z");

function job(overrides: Partial<AtsJob>): AtsJob {
  return {
    boardJobId: "1",
    title: "Registered Nurse",
    city: null,
    state: null,
    country: "Australia",
    remote: false,
    applyUrl: null,
    raw: {},
    updatedAt: null,
    ...overrides,
  };
}

describe("filterJobs", () => {
  it("keeps only located, recent, unique jobs", () => {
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
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1"]);
  });

  it("keeps postings in different states apart when neither has a city", () => {
    // Databricks: "Queensland, Australia" and "Australia" are separate Solutions Architect postings.
    const rows = filterJobs("company", [job({ boardJobId: "1", state: "Queensland" }), job({ boardJobId: "2" })], NOW);
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1", "2"]);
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
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1", "2"]);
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
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1"]);
  });

  it("keeps same-named cities in different states apart", () => {
    // Genuine Parts: "Hamilton, Victoria" and "Hamilton, New South Wales".
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Hamilton", state: "Victoria" }), job({ boardJobId: "2", city: "Hamilton", state: "New South Wales" })],
      NOW,
    );
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1", "2"]);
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
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1", "2"]);
  });

  it("treats one Workday requisition on several of a tenant's sites as the same job", () => {
    // KION: Trade Assistant JR-0099033 is listed on both its "KION_SCS" and "KIONGroup" sites.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", locationText: "Belrose, NSW, Australia", sharedId: "workday:kiongroup:JR-0099033" }),
        job({ boardJobId: "2", locationText: "Belrose, NSW, Australia", sharedId: "workday:kiongroup:JR-0099033" }),
      ],
      NOW,
    );
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1"]);
  });

  it("keeps a job the board gives no date for while it's listed, dated when first stored", () => {
    // BambooHR's list has no dates. Dropping such a job at 20 days only had it saved again the next night as a new job.
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "old", city: "Sydney" }), job({ boardJobId: "new", city: "Hobart" })],
      NOW,
      new Map([["old", new Date(NOW - 40 * day).toISOString()]]),
    );
    assert.deepEqual(rows.map((row) => row.board_job_id), ["old", "new"]);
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
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1"]);
  });

  it("keeps a job exactly 20 days old and drops one older", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Laverton", updatedAt: new Date(NOW - 20 * day).toISOString() }),
        job({ boardJobId: "2", city: "Laverton", title: "Other", updatedAt: new Date(NOW - 21 * day).toISOString() }),
      ],
      NOW,
    );
    assert.deepEqual(rows.map((row) => row.board_job_id), ["1"]);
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

describe("rowsToSave", () => {
  const rows = () => filterJobs("company", [job({ boardJobId: "1", city: "Sydney" }), job({ boardJobId: "2", city: "Perth" })], NOW);

  it("saves new jobs, and skips the ones saved unchanged last time", () => {
    const first = rowsToSave(rows(), new Map());
    assert.deepEqual(first.map((r) => r.board_job_id), ["1", "2"]);
    const stored = new Map(first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: r.content_hash! }]));
    assert.deepEqual(rowsToSave(rows(), stored as never), []);
  });

  it("saves a job when anything about it changed", () => {
    const first = rowsToSave(rows(), new Map());
    const stored = new Map(first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: r.content_hash! }]));
    const next = rows();
    next[1]!.raw_data = { description: "edited" };
    assert.deepEqual(rowsToSave(next, stored as never).map((r) => r.board_job_id), ["2"]);
  });

  it("saves a closed job listed again unchanged, so it's open again", () => {
    const first = rowsToSave(rows(), new Map());
    const stored = new Map(
      first.map((r) => [r.board_job_id, { duplicateKey: r.duplicate_key, lastUpdated: r.last_updated, contentHash: r.content_hash!, closed: r.board_job_id === "1" }]),
    );
    const saved = rowsToSave(rows(), stored);
    assert.deepEqual(saved.map((r) => [r.board_job_id, r.closed_at]), [["1", null]]);
  });
});

describe("companyHost", () => {
  it("gives a Workday tenant's sites one host, and BambooHR and Teamtailor companies their own", () => {
    assert.equal(companyHost("workday", "CBA.wd3/Private_Ad"), companyHost("workday", "cba.wd3/CommBank_Careers"));
    assert.notEqual(companyHost("workday", "cba.wd3/a"), companyHost("workday", "uq.wd3/a"));
    assert.notEqual(companyHost("bamboohr", "acme"), companyHost("bamboohr", "other"));
    assert.equal(companyHost("greenhouse", "acme"), companyHost("greenhouse", "other"));
  });
});

describe("withHostLock", () => {
  it("runs one company per host at a time, in order, and other hosts alongside", async () => {
    const events: string[] = [];
    const work = (name: string, ms: number) => async () => {
      events.push(`${name} start`);
      await new Promise((r) => setTimeout(r, ms));
      events.push(`${name} end`);
      return name;
    };
    const results = await Promise.all([
      withHostLock("a", work("a1", 20)),
      withHostLock("a", work("a2", 1)),
      withHostLock("b", work("b1", 5)),
    ]);
    assert.deepEqual(results, ["a1", "a2", "b1"]);
    assert.ok(events.indexOf("a1 end") < events.indexOf("a2 start"));
    assert.ok(events.indexOf("b1 start") < events.indexOf("a1 end"));
  });

  it("goes on to the next run on a host when one fails", async () => {
    const failed = withHostLock("c", async () => {
      throw new Error("boom");
    });
    const next = withHostLock("c", async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });
});

describe("filterJobs age limit", () => {
  it("keeps a job dated the day 20 days ago, whatever the time of the run", () => {
    const now = Date.parse("2026-11-30T16:00:00Z");
    const rows = filterJobs("company", [
      job({ boardJobId: "1", updatedAt: "2026-11-10T00:00:00.000Z" }),
      job({ boardJobId: "2", updatedAt: "2026-11-09T23:59:59.000Z", title: "Older" }),
    ], now);
    assert.deepEqual(rows.map((r) => r.board_job_id), ["1"]);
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
    const result = await syncCompanyName({ ...company, name: "Bellroy Australia" }, fetched("Bellroy"), async () =>
      assert.fail("renamed"),
    );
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
