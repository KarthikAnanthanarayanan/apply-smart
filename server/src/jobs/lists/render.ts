import type { Browser, Response, Route } from "playwright-core";
import { cleanText } from "../boards/githubList.js";
import { withoutElements } from "../boards/shared/html.js";
import { errorMessage } from "../../shared/errors.js";
import { inHostSlot, type PoliteResult } from "./politeFetch.js";

// Careers pages and ads that are drawn by JavaScript, read in a headless Chromium. The browser sends its own
// User-Agent (Chromium's "HeadlessChrome"), and every request it makes goes through politeFetch's rules: robots.txt
// allows it, it's to a public site that isn't the list's, it takes one of its host's two slots, and it waits out the
// host's Crawl-delay. Only the page, its scripts and their data calls are loaded: no images, fonts, media or styles.

const MAX_RENDERS = 4; // pages open at once; each page's requests still wait for their host's two slots
const MAX_REQUESTS = 80; // a page needing more than this to draw is left as it was drawn so far
const LOAD_TIMEOUT_MS = 30_000;
const SETTLE_TIMEOUT_MS = 10_000;
// A page still loading after this (its host asks for seconds between requests) is read as drawn so far.
const BUDGET_MS = 45_000;
const MAX_HTML_CHARS = 5_000_000;
const LOADED_TYPES = new Set(["document", "script", "xhr", "fetch"]);

// Whether a page shows its content only to JavaScript: it says so ("JavaScript is disabled"), or it has scripts and
// almost no text of its own.
// Job sites whose job lists are always drawn by script, however much text the page has without it.
const SCRIPT_DRAWN_LISTS = /^jobs\.dayforcehcm\.com$/i;

export function needsJavaScript(html: string, url?: string): boolean {
  try {
    if (url && SCRIPT_DRAWN_LISTS.test(new URL(url).hostname) && !/\/jobs\/\d+/.test(new URL(url).pathname)) return true;
  } catch {
    // not a URL: judged by the page alone
  }
  const visible = cleanText(withoutElements(withoutElements(html, "script"), "style"));
  if (
    /\b(enable|turn on|requires?|need) (your )?javascript\b|\bjavascript (is )?(disabled|required|not enabled|turned off)\b/i.test(visible)
  )
    return true;
  return visible.length < 300 && /<script\b/i.test(html);
}

// What the browser may load: a web page, its scripts and their data calls. Everything else is refused before it's sent.
export function mayLoad(resourceType: string): boolean {
  return LOADED_TYPES.has(resourceType);
}

let browser: Promise<Browser> | null = null;
let unavailable: string | null = null;
let open = 0;
const queue: (() => void)[] = [];

// The page as the browser draws it, or why it couldn't be. Never throws.
export async function renderPage(url: string): Promise<PoliteResult> {
  if (unavailable) return { ok: false, reason: unavailable, transient: false };
  while (open >= MAX_RENDERS) await new Promise<void>((resolve) => queue.push(resolve));
  open++;
  try {
    return await render(url);
  } finally {
    open--;
    queue.shift()?.();
  }
}

async function render(url: string): Promise<PoliteResult> {
  let chromium: Browser;
  try {
    browser ??= import("playwright-core").then((playwright) => playwright.chromium.launch({ headless: true }));
    chromium = await browser;
  } catch (err) {
    unavailable = `no headless browser: ${errorMessage(err)}`;
    browser = null;
    return { ok: false, reason: unavailable, transient: false };
  }
  const context = await chromium.newContext({ serviceWorkers: "block", acceptDownloads: false });
  try {
    const page = await context.newPage();
    let requests = 0;
    let refused: string | null = null;
    const deadline = Date.now() + BUDGET_MS;
    await page.route("**/*", async (route: Route) => {
      const request = route.request();
      if (!mayLoad(request.resourceType()) || ++requests > MAX_REQUESTS || Date.now() > deadline) return route.abort("blockedbyclient");
      // A redirect comes back to the browser, which asks for its target here again: each hop is checked.
      const response = await inHostSlot(request.url(), () =>
        Date.now() > deadline ? Promise.resolve(null) : route.fetch({ maxRedirects: 0, timeout: LOAD_TIMEOUT_MS }).catch(() => null),
      );
      if (response === null) {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) refused ??= `refused ${request.url()}`;
        return route.abort("blockedbyclient");
      }
      return route.fulfill({ response }).catch(() => undefined);
    });
    let res: Response | null;
    try {
      res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_TIMEOUT_MS });
    } catch (err) {
      if (refused) return { ok: false, reason: `robots.txt or the site rules ${refused}`, transient: false };
      return { ok: false, reason: `rendering failed: ${errorMessage(err).split("\n")[0]}`, transient: true };
    }
    const status = res?.status() ?? 0;
    if (status >= 400) return { ok: false, status, reason: `HTTP ${status}`, transient: status === 429 || status >= 500 };
    const settle = Math.min(SETTLE_TIMEOUT_MS, deadline - Date.now());
    if (settle > 0) await page.waitForLoadState("networkidle", { timeout: settle }).catch(() => undefined);
    const text = await page.content();
    if (text.length > MAX_HTML_CHARS) return { ok: false, status, reason: "rendered page too large", transient: false };
    return { ok: true, status, url: page.url(), text, contentType: "text/html" };
  } catch (err) {
    return { ok: false, reason: `rendering failed: ${errorMessage(err)}`, transient: true };
  } finally {
    await context.close().catch(() => undefined);
  }
}

// Closes the browser, once a list's run is done.
export async function closeRenderer(): Promise<void> {
  const running = browser;
  browser = null;
  if (running) await (await running.catch(() => null))?.close().catch(() => undefined);
}
