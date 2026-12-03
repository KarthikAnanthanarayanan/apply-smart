import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { checkSettings, numberSettings, readGeminiSettings, readPositiveInt, requireEnv } from "../env.js";

describe("readPositiveInt", () => {
  it("reads a positive integer, and null when unset or blank", () => {
    process.env.TEST_SETTING = " 800 ";
    assert.equal(readPositiveInt("TEST_SETTING"), 800);
    process.env.TEST_SETTING = "";
    assert.equal(readPositiveInt("TEST_SETTING"), null);
    delete process.env.TEST_SETTING;
    assert.equal(readPositiveInt("TEST_SETTING"), null);
  });

  it("names the setting when its value isn't usable, instead of quietly using a default", () => {
    for (const raw of ["abc", "0", "-5", "2.5"]) {
      process.env.TEST_SETTING = raw;
      assert.throws(() => readPositiveInt("TEST_SETTING"), new RegExp(`TEST_SETTING must be a positive integer, got "${raw}"`));
    }
    delete process.env.TEST_SETTING;
  });
});

describe("readGeminiSettings", () => {
  const names = ["GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_EMBEDDING_MODEL"] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it("names every missing required setting", () => {
    delete process.env.GEMINI_API_KEY;
    process.env.GEMINI_MODEL = " ";
    assert.throws(() => readGeminiSettings(), /Missing required environment variables: GEMINI_API_KEY, GEMINI_MODEL\./);
    process.env.GEMINI_MODEL = "a-model";
    assert.throws(() => readGeminiSettings(), /Missing required environment variable: GEMINI_API_KEY\./);
  });

  it("defaults the embedding model to gemini-embedding-2", () => {
    process.env.GEMINI_API_KEY = "key";
    process.env.GEMINI_MODEL = "a-model";
    delete process.env.GEMINI_EMBEDDING_MODEL;
    assert.deepEqual(readGeminiSettings(), { apiKey: "key", model: "a-model", embeddingModel: "gemini-embedding-2" });
    process.env.GEMINI_EMBEDDING_MODEL = "other-embedding";
    assert.equal(readGeminiSettings().embeddingModel, "other-embedding");
  });
});

describe("requireEnv", () => {
  it("returns the trimmed values in order", () => {
    process.env.TEST_A = " a ";
    process.env.TEST_B = "b";
    try {
      assert.deepEqual(requireEnv("TEST_A", "TEST_B"), ["a", "b"]);
    } finally {
      delete process.env.TEST_A;
      delete process.env.TEST_B;
    }
  });
});

describe("checkSettings", () => {
  it("rejects an unusable optional number at startup, not on first use", () => {
    process.env.GEMINI_API_KEY ||= "key";
    process.env.GEMINI_MODEL ||= "a-model";
    process.env.GEMINI_REQUEST_TIMEOUT_MS = "abc";
    try {
      assert.throws(() => checkSettings(), /GEMINI_REQUEST_TIMEOUT_MS must be a positive integer, got "abc"/);
    } finally {
      delete process.env.GEMINI_REQUEST_TIMEOUT_MS;
    }
    checkSettings();
  });
});

describe("numberSettings", () => {
  const names = [
    "GEMINI_GENERATE_REQUESTS_PER_MINUTE",
    "GEMINI_EMBED_TEXTS_PER_MINUTE",
    "SCORING_CONCURRENCY",
    "ACTIVE_USER_DAYS",
  ] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it("defaults to the paid tier: 300 generation requests and 1,000 embedded texts a minute, 4 scoring requests at once", () => {
    for (const name of names) delete process.env[name];
    assert.equal(numberSettings.geminiGenerateRequestsPerMinute(), 300);
    assert.equal(numberSettings.geminiEmbedTextsPerMinute(), 1_000);
    assert.equal(numberSettings.scoringConcurrency(), 4);
    assert.ok(!("geminiGenerateBackgroundRequestsPerDay" in numberSettings));
    assert.ok(!("geminiEmbedBackgroundTextsPerDay" in numberSettings));
  });

  it("scores users nightly who used the API in the last 14 days, unless ACTIVE_USER_DAYS says otherwise", () => {
    delete process.env.ACTIVE_USER_DAYS;
    assert.equal(numberSettings.activeUserDays(), 14);
    process.env.ACTIVE_USER_DAYS = "30";
    assert.equal(numberSettings.activeUserDays(), 30);
  });
});
