import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fetchJobs, toJob, type Get } from "../tiktok.js";
import { clearRobotsCache } from "../../lists/politeFetch.js";
import { boardOf } from "../../discovery/discoverCompanies.js";

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

// TikTok's API, as its careers page reads it (trimmed).
const FILTERS = {
  code: 0,
  data: {
    city_list: [
      { code: "CT_244", en_name: "Sydney", location_type: 3 },
      { code: "CT_11", en_name: "London", location_type: 3 },
    ],
  },
};
const post = (id: string, title: string) => ({
  id,
  code: "A208284",
  title,
  description: "TikTok LIVE Revenue:\nBuilds the revenue ecosystem.",
  requirement: "Minimum Qualifications\n- Pursuing a PhD & <3 years' work",
  recruit_type: { id: "202", en_name: "Intern" },
  job_category: { id: "1", en_name: "R&D" },
  job_subject: { id: "2", en_name: "PhD Intern - 2027 Start" },
  city_info: {
    code: "CT_244",
    en_name: "Sydney",
    parent: { code: "ST_69", en_name: "New South Wales", parent: { code: "CN_108", en_name: "Australia", parent: null } },
  },
});

function answer(body: unknown) {
  return { ok: true as const, status: 200, url: "", text: JSON.stringify(body), contentType: "application/json" };
}

// A stand-in for politeGet: the filters, then each search page from pages, recording each call.
function api(pages: unknown[][], count = pages.flat().length) {
  const calls: { url: string; json?: unknown; headers?: Record<string, string> }[] = [];
  const get: Get = async (url, options) => {
    calls.push({ url, json: options?.json, headers: options?.headers });
    if (url.endsWith("/config/job/filters/2")) return answer(FILTERS);
    const offset = (options?.json as { offset: number }).offset;
    return answer({ code: 0, data: { count, job_post_list: pages[offset / 50] ?? [] } });
  };
  return { get, calls };
}

describe("tiktok fetchJobs", () => {
  it("reads every job in each Australian city, a page of 50 at a time", async () => {
    const first = Array.from({ length: 50 }, (_, i) => post(String(1000 + i), `Engineer Intern ${i}`));
    const { get, calls } = api([
      first,
      [post("7660367862386673925", "Algorithm Engineer Intern (TikTok Live Revenue) - 2027 Start (PhD)")],
    ]);
    const res = await fetchJobs("tiktok", get);
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 51);
    assert.equal(res.companyName, "TikTok");
    const searches = calls.filter((c) => c.json !== undefined);
    assert.deepEqual(
      searches.map((c) => c.json),
      [
        { keyword: "", location_code_list: ["CT_244"], limit: 50, offset: 0 },
        { keyword: "", location_code_list: ["CT_244"], limit: 50, offset: 50 },
      ],
      "London's jobs are never asked for",
    );
    assert.equal(searches[0]!.headers?.["website-path"], "tiktok");
  });

  it("maps a post to a job: place, apply link, type and the ad's text as HTML", () => {
    const job = toJob(post("7660367862386673925", "Algorithm Engineer Intern - 2027 Start (PhD)"));
    assert.ok(job);
    assert.equal(job.boardJobId, "7660367862386673925");
    assert.equal(job.city, "Sydney");
    assert.equal(job.state, "New South Wales");
    assert.equal(job.country, "Australia");
    assert.equal(job.applyUrl, "https://lifeattiktok.com/search/7660367862386673925");
    assert.equal(job.metadata.employmentType, "internship");
    assert.equal(job.raw.location, "Sydney, New South Wales, Australia");
    assert.equal(
      job.raw.description,
      "<p>TikTok LIVE Revenue:<br>Builds the revenue ecosystem.</p><p>Minimum Qualifications<br>- Pursuing a PhD &amp; &lt;3 years' work</p>",
    );
  });

  it("skips a post with no id or title", () => {
    assert.equal(toJob({ ...post("1", "x"), id: null }), null);
    assert.equal(toJob({ ...post("1", "x"), title: " " }), null);
  });

  it("fails, closing nothing, when a page doesn't load or the API changes shape", async () => {
    const failing: Get = async (url) =>
      url.endsWith("/filters/2") ? answer(FILTERS) : { ok: false, status: 503, reason: "HTTP 503", transient: true };
    assert.deepEqual(await fetchJobs("tiktok", failing), { ok: false, reason: "HTTP 503", status: 503 });

    const reshaped: Get = async (url) => (url.endsWith("/filters/2") ? answer({ code: 0, data: { cities: [] } }) : answer({}));
    assert.equal((await fetchJobs("tiktok", reshaped)).ok, false);

    const noList: Get = async (url) => (url.endsWith("/filters/2") ? answer(FILTERS) : answer({ code: 0, data: { total: 3 } }));
    assert.equal((await fetchJobs("tiktok", noList)).ok, false);

    const refused: Get = async () => answer({ code: 403, message: "forbidden" });
    assert.equal((await fetchJobs("tiktok", refused)).ok, false);
  });

  it("asks for nothing when robots.txt disallows the API", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: string) => {
      sent.push(String(input));
      return String(input).endsWith("/robots.txt")
        ? new Response("User-agent: *\nDisallow: /api/\n")
        : new Response(JSON.stringify(FILTERS), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const res = await fetchJobs("tiktok");
    assert.equal(res.ok, false);
    assert.deepEqual(sent, ["https://api.lifeattiktok.com/robots.txt"]);
  });

  it("POSTs its search through the robots-checking client, with no User-Agent of its own", async () => {
    const sent: { url: string; method: string; headers: Headers; body: unknown }[] = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      sent.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body });
      if (String(input).endsWith("/robots.txt")) return new Response("");
      if (String(input).endsWith("/filters/2")) return new Response(JSON.stringify(FILTERS));
      return new Response(JSON.stringify({ code: 0, data: { count: 1, job_post_list: [post("5", "Graduate")] } }));
    }) as typeof fetch;
    const res = await fetchJobs("tiktok");
    assert.ok(res.ok);
    const search = sent.find((s) => s.url.endsWith("/job/posts"))!;
    assert.equal(search.method, "POST");
    assert.equal(search.headers.get("content-type"), "application/json");
    assert.equal(search.headers.get("user-agent"), null);
    assert.deepEqual(JSON.parse(String(search.body)), { keyword: "", location_code_list: ["CT_244"], limit: 50, offset: 0 });
  });

  it("knows only TikTok's own portal", async () => {
    assert.equal((await fetchJobs("bytedance", api([]).get)).ok, false);
  });

  it("is the board a link to TikTok's careers site is on", () => {
    assert.deepEqual(boardOf("https://lifeattiktok.com/search?keyword=graduate"), { jobBoard: "tiktok", boardId: "tiktok" });
    assert.deepEqual(boardOf("https://careers.tiktok.com/"), { jobBoard: "tiktok", boardId: "tiktok" });
  });
});
