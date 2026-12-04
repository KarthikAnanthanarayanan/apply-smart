import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adKey, leaveToProsple, removeEmployerCopies, sameRole, withoutProspleRoles, type RemoveDeps } from "../prospleDuplicates.js";

const role = (title: string, company_name: string | null, apply_url: string | null = null) => ({ title, company_name, apply_url });

describe("adKey", () => {
  it("is the same for links to the same ad", () => {
    assert.equal(adKey("https://www.Acme.com/en-US/careers/123/?utm_source=x"), adKey("http://acme.com/careers/123"));
    assert.equal(adKey("https://job-boards.greenhouse.io/acme/jobs/1"), adKey("https://boards.greenhouse.io/acme/jobs/1"));
    assert.notEqual(adKey("https://acme.com/job?id=1"), adKey("https://acme.com/job?id=2"));
    assert.equal(adKey("not a url"), null);
  });
});

describe("sameRole", () => {
  it("is the same ad, or the same employer with a similar title", () => {
    const prosple = role("2027 Technology Graduate Program", "Acme Bank Limited", "https://acme.com/careers/77");
    assert.ok(sameRole(prosple, role("Anything", "Other", "https://www.acme.com/careers/77/")));
    assert.ok(sameRole(prosple, role("Technology Graduate Program 2027", "Acme Bank", "https://boards.greenhouse.io/acme/jobs/1")));
    assert.ok(!sameRole(prosple, role("Technology Graduate Program 2027", "Brightdata", null)), "another employer");
    assert.ok(!sameRole(prosple, role("Senior Risk Manager", "Acme Bank", null)), "another role");
    assert.ok(!sameRole(role("Graduate Program", null), role("Graduate Program", "Acme Bank")), "no employer named");
  });
});

describe("withoutProspleRoles", () => {
  it("leaves out an employer's job that Prosple lists, logging the pair", () => {
    const logged: string[] = [];
    const rows = [role("Technology Graduate Program 2027", "Acme Bank"), role("Senior Risk Manager", "Acme Bank")];
    const left = withoutProspleRoles(rows, "Acme Bank", "greenhouse", [role("2027 Technology Graduate Program", "Acme Bank")], (l) =>
      logged.push(l),
    );
    assert.deepEqual(
      left.map((r) => r.title),
      ["Senior Risk Manager"],
    );
    assert.deepEqual(logged, [
      `prosple duplicate: kept "2027 Technology Graduate Program" (Acme Bank) over greenhouse's "Technology Graduate Program 2027" (Acme Bank)`,
    ]);
    assert.equal(withoutProspleRoles(rows, "Brightdata", "lever", [role("2027 Technology Graduate Program", "Acme Bank")]).length, 2);
  });

  it("keeps every job, with the error, when Prosple's roles can't be loaded", async () => {
    const rows = [role("Graduate Analyst", "Acme Bank")];
    const left = await leaveToProsple(rows, "Acme Bank", "greenhouse", async () => {
      throw new Error("timeout");
    });
    assert.deepEqual(left, { rows, error: "loading Prosple's roles failed: timeout" });
  });
});

describe("removeEmployerCopies", () => {
  it("deletes the employers' boards' copies of Prosple's roles, reading only those employers' jobs", async () => {
    const asked: string[][] = [];
    const removed: string[][] = [];
    const logged: string[] = [];
    const deps: RemoveDeps = {
      companies: async () => [
        { id: "c-acme", name: "Acme Bank", job_board: "greenhouse" },
        { id: "c-other", name: "Unrelated Pty Ltd", job_board: "lever" },
        { id: "c-prosple", name: "Prosple", job_board: "prosple" },
      ],
      postings: async (ids) => {
        asked.push(ids);
        return [
          { id: "j1", company_id: "c-acme", company_name: "Acme Bank", title: "Technology Graduate Program 2027", apply_url: null },
          { id: "j2", company_id: "c-acme", company_name: "Acme Bank", title: "Senior Risk Manager", apply_url: null },
        ];
      },
      remove: async (ids) => void removed.push(ids),
      log: (line) => logged.push(line),
    };
    const ids = await removeEmployerCopies([role("2027 Technology Graduate Program", "Acme Bank Limited")], deps);
    assert.deepEqual(ids, ["j1"]);
    assert.deepEqual(asked, [["c-acme"]]);
    assert.deepEqual(removed, [["j1"]]);
    assert.equal(logged.length, 1);
    assert.match(
      logged[0]!,
      /kept "2027 Technology Graduate Program" \(Acme Bank Limited\) over greenhouse's "Technology Graduate Program 2027"/,
    );
  });

  it("reads nothing when no saved company is one of Prosple's employers", async () => {
    let read = false;
    const deps: RemoveDeps = {
      companies: async () => [{ id: "c-other", name: "Unrelated Pty Ltd", job_board: "lever" }],
      postings: async () => ((read = true), []),
      remove: async () => assert.fail("nothing to delete"),
      log: () => {},
    };
    assert.deepEqual(await removeEmployerCopies([role("Graduate Program", "Acme Bank")], deps), []);
    assert.equal(read, false);
  });
});
