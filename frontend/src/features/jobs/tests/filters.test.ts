import { describe, expect, it } from "vitest";
import type { Job } from "../../../api/jobs";
import { filterCount, filterKey, NO_FILTERS, passesFilters, type Filters } from "../filters";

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
  it("count, and key the same whatever the order picked", () => {
    expect(filterCount(on({ where: ["VIC"], type: ["internship"] }))).toBe(2);
    expect(filterKey(on({ where: ["NSW", "VIC"] }))).toBe(filterKey(on({ where: ["VIC", "NSW"] })));
  });
});
