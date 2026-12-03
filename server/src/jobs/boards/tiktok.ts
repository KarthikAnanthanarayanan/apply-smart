import { isRecord, stringOrNull, validJob, type AtsJob, type FetchJobsResult } from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { placeJob } from "../location/normalise.js";
import { politeGet, type PoliteOptions, type PoliteResult } from "../lists/politeFetch.js";

// TikTok's careers site (lifeattiktok.com) is a JavaScript page that reads its jobs from its own public API: the cities
// it hires in, then each city's jobs, 50 at a time. The board id is the site's portal name, "tiktok".
const API = "https://api.lifeattiktok.com/api/v1";
const SITE = "https://lifeattiktok.com";
const PAGE_SIZE = 50;
const MAX_PAGES = 40; // 2,000 jobs in one city is more than TikTok has ever listed in Australia
const PORTALS = new Set(["tiktok"]);

export type Get = (url: string, options?: PoliteOptions) => Promise<PoliteResult>;

// Every TikTok job in an Australian city. A city whose jobs can't all be read fails the fetch, so no job is closed for
// a page that didn't load.
export async function fetchJobs(companyBoardId: string, get: Get = politeGet): Promise<FetchJobsResult> {
  if (!PORTALS.has(companyBoardId)) return { ok: false, reason: `not a TikTok portal: ${companyBoardId}` };
  const headers = {
    "website-path": companyBoardId,
    "portal-channel": companyBoardId,
    "portal-platform": "pc",
    env: companyBoardId,
    "accept-language": "en-US",
  };
  const filters = await read(get, `${API}/config/job/filters/2`, { headers });
  if (!filters.ok) return filters;
  const cities = isRecord(filters.data) && Array.isArray(filters.data.city_list) ? filters.data.city_list.filter(isRecord) : null;
  if (!cities) return { ok: false, reason: "TikTok's city list has changed shape" };
  const australian = cities.flatMap((city) => {
    const code = stringOrNull(city.code);
    const name = stringOrNull(city.en_name);
    return code && name && placeJob({ locations: [{ text: name }] }).country === "Australia" ? [code] : [];
  });

  const jobs: AtsJob[] = [];
  const seen = new Set<string>();
  for (const city of australian) {
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES} pages of jobs in ${city}` };
      const res = await read(get, `${API}/public/supplier/search/job/posts`, {
        headers,
        json: { keyword: "", location_code_list: [city], limit: PAGE_SIZE, offset: page * PAGE_SIZE },
      });
      if (!res.ok) return res;
      const count = isRecord(res.data) ? res.data.count : undefined;
      const posts = isRecord(res.data) && Array.isArray(res.data.job_post_list) ? res.data.job_post_list.filter(isRecord) : null;
      if (typeof count !== "number" || !posts) return { ok: false, reason: "TikTok's job list has changed shape" };
      for (const post of posts) {
        const job = toJob(post);
        if (job && !seen.has(job.boardJobId)) {
          seen.add(job.boardJobId);
          jobs.push(job);
        }
      }
      if (posts.length < PAGE_SIZE || (page + 1) * PAGE_SIZE >= count) break;
    }
  }
  return { ok: true, jobs, companyName: "TikTok", companyNameSource: "board" };
}

// One API call's data, when TikTok answered with code 0.
async function read(
  get: Get,
  url: string,
  options: PoliteOptions,
): Promise<{ ok: true; data: unknown } | { ok: false; reason: string; status?: number }> {
  const res = await get(url, { ...options, accept: "application/json" });
  if (!res.ok) return { ok: false, reason: res.reason, status: res.status };
  let body: unknown;
  try {
    body = JSON.parse(res.text);
  } catch {
    return { ok: false, reason: "TikTok's answer wasn't JSON" };
  }
  if (!isRecord(body) || body.code !== 0) return { ok: false, reason: `TikTok answered code ${isRecord(body) ? String(body.code) : "?"}` };
  return { ok: true, data: body.data };
}

export function toJob(post: Record<string, unknown>): AtsJob | null {
  const valid = validJob(post.id, post.title);
  if (!valid || !/^\d+$/.test(valid.id)) return null;
  // city_info: the city, its state, then its country, each the parent of the one before.
  const places: string[] = [];
  for (let place: unknown = post.city_info; isRecord(place) && places.length < 4; place = place.parent) {
    const name = stringOrNull(place.en_name);
    if (name) places.push(name);
  }
  const recruitType = isRecord(post.recruit_type) ? stringOrNull(post.recruit_type.en_name) : null;
  const subject = isRecord(post.job_subject) ? stringOrNull(post.job_subject.en_name) : null;
  const category = isRecord(post.job_category) ? stringOrNull(post.job_category.en_name) : null;
  const description = [stringOrNull(post.description), stringOrNull(post.requirement)].filter((part): part is string => part !== null);
  const raw = {
    id: valid.id,
    code: stringOrNull(post.code),
    title: valid.title,
    location: places.join(", ") || null,
    recruit_type: recruitType,
    job_subject: subject,
    category,
    // The ad's two sections, as HTML for jobDescription: TikTok sends them as plain text.
    description: description.length > 0 ? description.map(paragraphs).join("") : null,
  };
  return {
    boardJobId: valid.id,
    title: valid.title,
    ...placeJob({ locations: [{ text: raw.location }] }),
    ...withMetadata("tiktok", raw, valid.title),
    applyUrl: `${SITE}/search/${valid.id}`,
    updatedAt: null, // the list gives no date: ingestion dates a job when it first sees it
    raw,
  };
}

function paragraphs(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return escaped
    .split(/\n{2,}/)
    .map((block) => `<p>${block.replace(/\n/g, "<br>")}</p>`)
    .join("");
}
