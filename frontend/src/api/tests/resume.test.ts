import { afterEach, describe, expect, it, vi } from "vitest";
import { respondWith } from "../../../project/tests/support/fetchMock";
import { fetchLatestResume } from "../resume";

afterEach(() => vi.unstubAllGlobals());

describe("fetchLatestResume", () => {
  it("treats a missing resume as none yet", async () => {
    respondWith(404, { error: "Not found" });
    await expect(fetchLatestResume("tok")).resolves.toBeNull();
  });

  it("passes other failures on", async () => {
    respondWith(500, { error: "Broken" });
    await expect(fetchLatestResume("tok")).rejects.toMatchObject({ status: 500 });
  });
});
