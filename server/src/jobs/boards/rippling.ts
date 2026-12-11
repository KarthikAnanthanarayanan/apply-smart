import { setTimeout as sleep } from "node:timers/promises";
import {
  getJsonRetrying,
  isRecord,
  NOT_JSON,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  webUrlOrNull,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";
import { numberSettings } from "../../shared/env.js";

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const API = "https://api.rippling.com/platform/api/ats/v2/board";

type Failure = { ok: false; reason: string; status?: number };

// The board API is public. If it ever asks for authentication or answers with a page instead of JSON, it has changed,
// and the fetch fails saying so rather than reading nothing.
function changedApi(res: Failure, url: string): Failure {
  if (res.status === 401 || res.status === 403) {
    console.error(`Rippling asked for authentication (${res.status}) at ${url}: its public board API may have changed`);
    return { ok: false, reason: `Rippling asked for authentication (${res.status})`, status: res.status };
  }
  if (res.reason === NOT_JSON) {
    console.error(`Rippling answered with a page, not JSON, at ${url}: its public board API may have changed`);
    return { ok: false, reason: "Rippling answered with a page, not JSON" };
  }
  return res;
}

// The list has a job once per location: [{ id, name, url, locations: [one] }, { same id, another location }, ...].
export async function fetchJobs(companyBoardId: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<FetchJobsResult> {
  const items: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_SIZE} jobs` }; // closing the rest would be wrong
    if (page > 0) await wait(numberSettings.boardPageIntervalMs());
    const url = `${API}/${encodeURIComponent(companyBoardId)}/jobs?pageSize=${PAGE_SIZE}&page=${page}`;
    const res = await getJsonRetrying(url);
    if (!res.ok) return changedApi(res, url);
    if (!isRecord(res.body) || !Array.isArray(res.body.items)) return unexpectedShape("{ items: [...] }");
    items.push(...records(res.body.items));
    const totalPages = typeof res.body.totalPages === "number" ? res.body.totalPages : 0;
    if (page + 1 >= totalPages || res.body.items.length === 0) break;
  }

  const byId = new Map<string, { title: string; item: Record<string, unknown>; places: Record<string, unknown>[] }>();
  for (const item of items) {
    const valid = validJob(item.id, item.name);
    if (!valid) continue;
    const entry = byId.get(valid.id) ?? { title: valid.title, item, places: [] };
    entry.places.push(...records(item.locations));
    byId.set(valid.id, entry);
  }

  const jobs = [...byId.entries()].map(
    ([id, { title, item, places }]): AtsJob => ({
      boardJobId: id,
      title,
      ...placeJob(
        {
          locations: places.map((place) => ({
            address: joinAddress(place.city, place.state, place.country),
            text: stringOrNull(place.name),
          })),
        },
        companyBoardId,
      ),
      ...withMetadata("rippling", { locations: places }, title),
      applyUrl: webUrlOrNull(item.url),
      // The list gives no dates: a job is dated when first stored.
      updatedAt: null,
      raw: { ...item, locations: places },
    }),
  );
  // The list has no company name; a job's detail does.
  const australian = jobs.find((job) => job.country !== null);
  return withCompanyName(jobs, [
    [
      "board",
      australian &&
        (async () => {
          const detail = await fetchDetail(companyBoardId, australian.boardJobId);
          return detail.ok ? stringOrNull(detail.job.companyName) : null;
        }),
    ],
  ]);
}

// The ad itself; the company's own blurb is left out.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const detail = await fetchDetail(companyBoardId, id);
  if (!detail.ok) return detail;
  const description = isRecord(detail.job.description) ? detail.job.description.role : detail.job.description;
  return { ok: true, description: stringOrNull(description) };
}

async function fetchDetail(companyBoardId: string, id: string): Promise<{ ok: true; job: Record<string, unknown> } | Failure> {
  const url = `${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(id)}`;
  const res = await getJsonRetrying(url);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : changedApi(res, url);
  if (!isRecord(res.body)) return unexpectedShape("{ description: {...} }");
  return { ok: true, job: res.body };
}
