import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  clearRobotsCache,
  inHostSlot,
  isPublicHost,
  MAX_PER_HOST,
  parseCrawlDelay,
  parseRobots,
  politeGet,
  robotsAllow,
} from "../politeFetch.js";

const realFetch = globalThis.fetch;
beforeEach(clearRobotsCache);
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Sent {
  url: string;
  headers: Headers;
}

// Each URL answers with the response its handler gives; every request is recorded.
function serve(handler: (url: string) => Response | Promise<Response>, sent: Sent[] = []): Sent[] {
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    sent.push({ url: String(input), headers: new Headers(init?.headers) });
    return handler(String(input));
  }) as typeof fetch;
  return sent;
}

describe("robots.txt", () => {
  it("reads only the * group, and the longest matching rule wins, Allow on a tie", () => {
    const rules = parseRobots(
      "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /careers/\nAllow: /careers/jobs/\nDisallow: /*.pdf$\n",
    );
    assert.equal(robotsAllow(rules, "/"), true);
    assert.equal(robotsAllow(rules, "/careers/search"), false);
    assert.equal(robotsAllow(rules, "/careers/jobs/123"), true);
    assert.equal(robotsAllow(rules, "/files/ad.pdf"), false);
    assert.equal(robotsAllow(rules, "/files/ad.pdf?x=1"), true);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nAllow: /a\nDisallow: /a\n"), "/a"), true);
  });

  it("keeps a group's rules when another agent shares the group, and ends the group at the next User-agent after rules", () => {
    const shared = parseRobots("User-agent: *\nUser-agent: SomeBot\nDisallow: /private\n");
    assert.equal(robotsAllow(shared, "/private/x"), false);
    const two = parseRobots("User-agent: *\nDisallow: /private\n\nUser-agent: SomeBot\nDisallow: /\n");
    assert.equal(robotsAllow(two, "/private/x"), false);
    assert.equal(robotsAllow(two, "/jobs/1"), true, "SomeBot's Disallow: / isn't ours");
  });

  it("reads a rule with a comment after it, and any spacing around the colon", () => {
    assert.equal(robotsAllow(parseRobots("User-agent: * # everyone\nDisallow: /private # staff only\n"), "/private/x"), false);
    assert.equal(robotsAllow(parseRobots("user-agent:*\ndisallow :/private\n"), "/private/x"), false);
  });

  it("lets the longest match win whatever the order, and Allow win a tie whatever the order", () => {
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /\nAllow: /jobs\n"), "/jobs/1"), true);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nAllow: /jobs\nDisallow: /jobs/private\n"), "/jobs/private/1"), false);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /a\nAllow: /a\n"), "/a"), true);
  });

  it("Common Crawl's index robots.txt disallows us", () => {
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /\n"), "/CC-MAIN-2026-40-index?url=x"), false);
  });
});

describe("politeGet", () => {
  it("sends nothing to a path robots.txt disallows", async () => {
    const sent = serve((url) => (url.endsWith("/robots.txt") ? new Response("User-agent: *\nDisallow: /private\n") : new Response("page")));
    const res = await politeGet("https://employer.example.com/private/ad");
    assert.equal(res.ok, false);
    assert.deepEqual(
      sent.map((s) => s.url),
      ["https://employer.example.com/robots.txt"],
    );
  });

  it("treats a missing robots.txt as allowing all, and an erroring one as disallowing all", async () => {
    serve((url) => (url.endsWith("/robots.txt") ? new Response("", { status: 404 }) : new Response("ok")));
    assert.equal((await politeGet("https://a.example.com/x")).ok, true);
    clearRobotsCache();
    const sent = serve((url) => (url.endsWith("/robots.txt") ? new Response("", { status: 503 }) : new Response("ok")));
    assert.equal((await politeGet("https://b.example.com/x")).ok, false);
    assert.ok(sent.every((s) => s.url.endsWith("/robots.txt")));
  });

  it("sends the HTTP client's own User-Agent: none of its own, and no browser's", async () => {
    const sent = serve(() => new Response("ok"));
    await politeGet("https://c.example.com/x", { accept: "text/html" });
    for (const s of sent) assert.equal(s.headers.get("user-agent"), null);
  });

  it("checks each redirect against its host's robots.txt", async () => {
    const sent = serve((url) => {
      if (url === "https://d.example.com/robots.txt") return new Response("");
      if (url === "https://e.example.com/robots.txt") return new Response("User-agent: *\nDisallow: /\n");
      if (url === "https://d.example.com/ad") return new Response(null, { status: 301, headers: { location: "https://e.example.com/ad" } });
      return new Response("should not be fetched");
    });
    const res = await politeGet("https://d.example.com/ad");
    assert.equal(res.ok, false);
    assert.ok(!sent.some((s) => s.url === "https://e.example.com/ad"));
  });

  it("retries a 429, then succeeds", async () => {
    let calls = 0;
    serve((url) =>
      url.endsWith("/robots.txt")
        ? new Response("")
        : ++calls === 1
          ? new Response("", { status: 429, headers: { "retry-after": "0" } })
          : new Response("ok"),
    );
    const res = await politeGet("https://f.example.com/x");
    assert.equal(res.ok, true);
    assert.equal(calls, 2);
  });

  it("doesn't retry a 404, and marks it not transient", async () => {
    let calls = 0;
    serve((url) => (url.endsWith("/robots.txt") ? new Response("") : (calls++, new Response("", { status: 404 }))));
    const res = await politeGet("https://g.example.com/x");
    assert.equal(res.ok, false);
    assert.equal(!res.ok && res.transient, false);
    assert.equal(calls, 1);
  });

  it(`sends at most ${MAX_PER_HOST} requests to one host at once`, async () => {
    let active = 0;
    let most = 0;
    serve(async (url) => {
      if (url.endsWith("/robots.txt")) return new Response("");
      active++;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return new Response("ok");
    });
    await Promise.all(Array.from({ length: 6 }, (_, i) => politeGet(`https://h.example.com/${i}`)));
    assert.equal(most, MAX_PER_HOST);
  });

  it("refuses anything but web links", async () => {
    const sent = serve(() => new Response("ok"));
    assert.equal((await politeGet("file:///etc/passwd")).ok, false);
    assert.equal((await politeGet("not a url")).ok, false);
    assert.equal(sent.length, 0);
  });
});

describe("robots.txt answering 429", () => {
  it("disallows everything, rather than reading it as no rules", async () => {
    const sent = serve((url) => (url.endsWith("/robots.txt") ? new Response("", { status: 429 }) : new Response("ok")));
    assert.equal((await politeGet("https://busy.example.com/x")).ok, false);
    assert.ok(sent.every((s) => s.url.endsWith("/robots.txt")));
  });
});

describe("politeGet under load", () => {
  it("finishes when every slot on a host is held by requests redirected to a new origin on that host", async () => {
    serve(async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (url.endsWith("/robots.txt")) return new Response("");
      const { protocol, pathname } = new URL(url);
      if (protocol === "http:") return new Response("ok");
      // https -> http on the same host: a new origin, whose robots.txt needs a slot on the same host.
      return new Response(null, { status: 301, headers: { location: `http://a.example.com${pathname}` } });
    });
    const all = Promise.all([..."123456"].map((n) => politeGet(`https://a.example.com/${n}`)));
    const timeout = new Promise<"stuck">((resolve) => setTimeout(() => resolve("stuck"), 5_000).unref());
    const results = await Promise.race([all, timeout]);
    assert.notEqual(results, "stuck");
    assert.ok((results as { ok: boolean }[]).every((r) => r.ok));
  });
});

describe("hosts never requested", () => {
  it("refuses private, local and literal addresses before sending anything", async () => {
    const sent = serve(() => new Response("ok"));
    for (const url of [
      "http://localhost/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/",
      "http://0.0.0.10/",
      "http://intranet/",
      "http://printer/",
      "http://localhost./",
      "https://printer.local./",
      "https://printer.local/",
    ])
      assert.equal((await politeGet(url)).ok, false, url);
    assert.equal(sent.length, 0);
    for (const host of ["careers.acme.com.au", "boards.greenhouse.io", "1password.com", "WWW.ACME.COM."])
      assert.ok(isPublicHost(host), host);
  });

  it("keeps the start of a refused JSON request's answer, and nothing of a refused page", async () => {
    serve((url) =>
      url.endsWith("/robots.txt")
        ? new Response("")
        : url.endsWith("/api")
          ? new Response('{"errors":[{"message":"Invalid Client Credentials."}]}', {
              status: 401,
              headers: { "content-type": "application/json" },
            })
          : new Response("<h1>Forbidden</h1>", { status: 403, headers: { "content-type": "text/html" } }),
    );
    const api = await politeGet("https://api.example.com/api", { json: { query: "{ x }" }, retries: 0 });
    assert.ok(!api.ok);
    assert.equal(api.errorBody, '{"errors":[{"message":"Invalid Client Credentials."}]}');
    const page = await politeGet("https://api.example.com/page", { retries: 0 });
    assert.ok(!page.ok);
    assert.equal(page.errorBody, undefined);
  });

  it("refuses a redirect to a private address", async () => {
    const sent = serve((url) =>
      url.endsWith("/robots.txt")
        ? new Response("")
        : new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    assert.equal((await politeGet("https://public.example.com/x")).ok, false);
    assert.ok(!sent.some((s) => s.url.includes("169.254")));
  });
});

describe("from the security review", () => {
  it("never follows a robots.txt redirect to a private address, and then disallows everything", async () => {
    for (const target of ["http://169.254.169.254/latest/meta-data/", "file:///etc/passwd"]) {
      clearRobotsCache();
      const sent = serve((url) =>
        url === "https://acme.com.au/robots.txt" ? new Response(null, { status: 302, headers: { location: target } }) : new Response("ok"),
      );
      const result = await politeGet("https://acme.com.au/careers");
      assert.deepEqual(
        sent.map((s) => s.url),
        ["https://acme.com.au/robots.txt"],
        target,
      );
      assert.equal(result.ok, false, target);
    }
  });

  it("matches a robots rule full of wildcards in linear time", () => {
    const rules = parseRobots(`User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*a*a*a*a*X\n`);
    const started = Date.now();
    assert.equal(robotsAllow(rules, `/${"a".repeat(5000)}`), true);
    assert.ok(Date.now() - started < 200, `${Date.now() - started}ms`);
    assert.equal(robotsAllow(rules, `/${"a".repeat(20)}X`), false);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /a*b$\n"), "/axxb"), false);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /a*b$\n"), "/axxbc"), true);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /*.pdf$\n"), "/x.pdf.pdf"), false);
  });

  it("compares percent-encoded paths decoded, as RFC 9309 says", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /admin\nDisallow: /caf%C3%A9\n");
    assert.equal(robotsAllow(rules, "/%61dmin/x"), false);
    assert.equal(robotsAllow(rules, "/café/menu"), false);
    assert.equal(robotsAllow(rules, "/caf%c3%a9/menu"), false);
  });

  it("stops reading a body past the size limit, even when no length is declared", async () => {
    let pulled = 0;
    serve((url) =>
      url.endsWith("/robots.txt")
        ? new Response("")
        : new Response(
            new ReadableStream({
              pull(controller) {
                pulled += 1_000_000;
                controller.enqueue(new Uint8Array(1_000_000).fill(97));
                if (pulled > 50_000_000) controller.close();
              },
            }),
          ),
    );
    const result = await politeGet("https://acme.com.au/huge");
    assert.equal(result.ok, false);
    assert.ok(pulled <= 7_000_000, `read ${pulled} bytes`);
  });

  it("reads a sitemap up to the larger limit it asks for, and no further", async () => {
    const body = (size: number) => new Response(new Uint8Array(size).fill(97), { headers: { "content-length": String(size) } });
    serve((url) => (url.endsWith("/robots.txt") ? new Response("") : body(url.endsWith("/six") ? 6_000_000 : 60_000_000)));
    assert.equal((await politeGet("https://acme.com.au/six")).ok, false);
    assert.equal((await politeGet("https://acme.com.au/six", { maxBytes: 50_000_000 })).ok, true);
    assert.equal((await politeGet("https://acme.com.au/sixty", { maxBytes: 50_000_000 })).ok, false);
  });

  it("refuses names with several trailing dots and cluster or reverse-DNS names", () => {
    for (const host of ["printer.local..", "kubernetes.default.svc", "router.home.arpa", "1.0.0.127.in-addr.arpa"])
      assert.ok(!isPublicHost(host), host);
  });
});

describe("from the fix review", () => {
  it("weighs rules by their decoded length, and never decodes an escaped wildcard, end or invalid byte into a match", () => {
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /admin/\nAllow: /%61dmin\n"), "/admin/secret"), false);
    assert.equal(robotsAllow(parseRobots("User-agent: *\nDisallow: /admin\n"), "/admi%6E%FFx"), false);
    const literal = parseRobots("User-agent: *\nDisallow: /x\nAllow: /x%2A$\n");
    assert.equal(robotsAllow(literal, "/xyz"), false);
    assert.equal(robotsAllow(literal, "/x%2A"), true);
  });
});

describe("Crawl-delay", () => {
  it("reads the * group's delay only", () => {
    assert.equal(parseCrawlDelay("User-agent: *\nCrawl-delay: 5\nDisallow: /api/\n"), 5_000);
    assert.equal(parseCrawlDelay("User-agent: bedrockbot\nCrawl-delay: 60\n\nUser-agent: *\nDisallow: /me/\n"), 0);
    assert.equal(parseCrawlDelay("User-agent: *\nCrawl-delay: 0.5\n"), 500);
    assert.equal(parseCrawlDelay("User-agent: *\nCrawl-delay: soon\n"), 0);
  });

  it("spaces requests to a host by the delay its robots.txt asks for", async () => {
    const sentAt: number[] = [];
    serve((url) => {
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nCrawl-delay: 1\n");
      sentAt.push(Date.now());
      return new Response("ok");
    });
    const results = await Promise.all([politeGet("https://slow.example.org/a"), politeGet("https://slow.example.org/b")]);
    assert.ok(results.every((r) => r.ok));
    assert.equal(sentAt.length, 2);
    assert.ok(Math.abs(sentAt[1]! - sentAt[0]!) >= 950, `sent ${sentAt[1]! - sentAt[0]!}ms apart`);
  });

  it("leaves a host alone that asks for more than 30s between requests", async () => {
    const sent = serve((url) => (url.endsWith("/robots.txt") ? new Response("User-agent: *\nCrawl-delay: 120\n") : new Response("ok")));
    const res = await politeGet("https://glacial.example.org/jobs");
    assert.equal(res.ok, false);
    assert.deepEqual(
      sent.map((s) => new URL(s.url).pathname),
      ["/robots.txt"],
    );
  });
});

describe("inHostSlot (a headless browser's requests)", () => {
  it("never runs a request to a private address or a path robots.txt disallows", async () => {
    const sent = serve((url) => new Response(url.endsWith("/robots.txt") ? "User-agent: *\nDisallow: /private\n" : "ok"));
    let ran = 0;
    const run = async () => ++ran;
    assert.equal(await inHostSlot("http://127.0.0.1/x", run), null);
    assert.equal(await inHostSlot("https://acme.com.au/private/x", run), null);
    assert.equal(ran, 0);
    assert.ok(!sent.some((s) => s.url.includes("127.0.0.1") || s.url.includes("/private")));
    assert.equal(await inHostSlot("https://acme.com.au/careers", run), 1);
  });
});
