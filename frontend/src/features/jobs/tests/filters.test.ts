import { describe, expect, it } from "vitest";
import type { Job } from "../../../api/jobs";
import { addFilterParams, filterCount, filterKey, NO_FILTERS, passesFilters, toggled, type Filters } from "../filters";

const job = (patch: Partial<Job>) =>
  ({ jobId: "j", title: "t", company: null, location: null, state: null, workMode: null, employmentType: null, ...patch }) as Job;
const on = (patch: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...patch });

describe("passesFilters", () => {
  it("passes every job with no filter on", () => {
    expect(passesFilters(job({}), NO_FILTERS)).toBe(true);
  });

  it("finds a state's code in the location as a whole word, more places or not", () => {
    expect(passesFilters(job({ location: "Sydney NSW +3" }), on({ where: ["NSW"] }))).toBe(true);
    expect(passesFilters(job({ location: "Melbourne VIC" }), on({ where: ["NSW"] }))).toBe(false);
    expect(passesFilters(job({ location: "Swansea" }), on({ where: ["SA"] }))).toBe(false);
    expect(passesFilters(job({ location: "Adelaide SA" }), on({ where: ["SA"] }))).toBe(true);
    expect(passesFilters(job({ location: "Queensland", state: "Queensland" }), on({ where: ["QLD"] }))).toBe(true);
  });

  it("passes a remote job for every location", () => {
    expect(passesFilters(job({ location: "Remote (Australia)", workMode: "remote" }), on({ where: ["TAS"] }))).toBe(true);
    expect(passesFilters(job({ location: "Perth WA", workMode: "remote" }), on({ where: ["NT"] }))).toBe(true);
  });

  it("passes any value within a group", () => {
    const filters = on({ where: ["VIC", "NSW"], type: ["internship", "graduate"] });
    expect(passesFilters(job({ location: "Melbourne VIC", employmentType: "graduate" }), filters)).toBe(true);
    expect(passesFilters(job({ location: "Sydney NSW", employmentType: "internship" }), filters)).toBe(true);
  });

  it("needs every group on to pass", () => {
    const filters = on({ where: ["VIC"], mode: ["hybrid"], type: ["internship"] });
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: "internship" }), filters)).toBe(true);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "on_site", employmentType: "internship" }), filters)).toBe(false);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: "full_time" }), filters)).toBe(false);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: null }), filters)).toBe(false);
  });
});

describe("the filters themselves", () => {
  it("toggle a value on and off, count, and key the same whatever the order picked", () => {
    const a = toggled(toggled(NO_FILTERS, "where", "VIC"), "type", "internship");
    expect(filterCount(a)).toBe(2);
    expect(filterKey(toggled(toggled(NO_FILTERS, "where", "NSW"), "where", "VIC"))).toBe(
      filterKey(toggled(toggled(NO_FILTERS, "where", "VIC"), "where", "NSW")),
    );
    expect(toggled(a, "where", "VIC")).toEqual(on({ type: ["internship"] }));
  });

  it("go to the server as repeated state, mode and type parameters", () => {
    const params = new URLSearchParams();
    addFilterParams(params, on({ where: ["VIC", "NSW"], mode: ["remote"], type: ["graduate"] }));
    expect(params.toString()).toBe("state=VIC&state=NSW&mode=remote&type=graduate");
  });
});
