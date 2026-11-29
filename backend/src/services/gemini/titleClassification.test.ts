import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_STANDARD_TITLES,
  toSynonymRows,
  toTitleMapping,
  type StandardTitle,
} from "./titleClassification.js";

const labels: StandardTitle[] = Array.from({ length: 10 }, (_, i) => ({
  id: `id-${i}`,
  name: `occupation ${i}`,
}));

describe("toTitleMapping", () => {
  it("drops out-of-range label numbers", () => {
    const mapping = toTitleMapping(
      ["software engineer"],
      new Map([[0, [-1, 2, 10, 99]]]),
      labels,
    );
    assert.deepEqual(mapping.get("software engineer"), ["id-2"]);
  });

  it("removes duplicate labels, keeping the first position", () => {
    const mapping = toTitleMapping(
      ["data analyst"],
      new Map([[0, [3, 1, 3, 1, 4]]]),
      labels,
    );
    assert.deepEqual(mapping.get("data analyst"), ["id-3", "id-1", "id-4"]);
  });

  it(`keeps at most ${MAX_STANDARD_TITLES} labels, best first`, () => {
    const mapping = toTitleMapping(
      ["engineer"],
      new Map([[0, [9, 8, 7, 6, 5, 4, 3]]]),
      labels,
    );
    assert.deepEqual(
      mapping.get("engineer"),
      ["id-9", "id-8", "id-7", "id-6", "id-5"].slice(0, MAX_STANDARD_TITLES),
    );
  });

  it("counts the cap after dropping invalid and duplicate labels", () => {
    const mapping = toTitleMapping(
      ["engineer"],
      new Map([[0, [50, 1, 1, -3, 2, 3, 4, 5, 6]]]),
      labels,
    );
    assert.deepEqual(mapping.get("engineer"), [
      "id-1",
      "id-2",
      "id-3",
      "id-4",
      "id-5",
    ]);
  });

  it("ignores unknown title indexes", () => {
    const mapping = toTitleMapping(
      ["a", "b"],
      new Map([
        [-1, [1]],
        [2, [1]],
        [7, [1]],
        [1, [2]],
      ]),
      labels,
    );
    assert.deepEqual([...mapping], [["b", ["id-2"]]]);
  });

  it("leaves out titles with an empty list or only invalid labels", () => {
    const mapping = toTitleMapping(
      ["talent community", "general application"],
      new Map([
        [0, []],
        [1, [42]],
      ]),
      labels,
    );
    assert.equal(mapping.size, 0);
  });
});

describe("toSynonymRows", () => {
  it("preserves best-first order as rank starting at 1", () => {
    const rows = toSynonymRows(
      toTitleMapping(["swe"], new Map([[0, [5, 2, 7]]]), labels),
    );
    assert.deepEqual(rows, [
      { title: "swe", standard_title_id: "id-5", rank: 1 },
      { title: "swe", standard_title_id: "id-2", rank: 2 },
      { title: "swe", standard_title_id: "id-7", rank: 3 },
    ]);
  });
});
