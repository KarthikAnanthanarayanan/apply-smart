import { setTimeout as sleep } from "node:timers/promises";
import {
  getJsonRetrying,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";
import { numberSettings } from "../../shared/env.js";

const PAGE_SIZE = 100;
const MAX_PAGES = 100; // 10,000 postings
const API = "https://api.smartrecruiters.com/v1/companies";

// The posting API lists public postings only, here those in Australia (each posting has one location). A company that
// isn't a customer has none: { totalFound: 0 }.
export async function fetchJobs(companyBoardId: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<FetchJobsResult> {
  const postings: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * PAGE_SIZE} jobs` }; // closing the rest would be wrong
    if (page > 0) await wait(numberSettings.boardPageIntervalMs());
    const res = await getJsonRetrying(
      `${API}/${encodeURIComponent(companyBoardId)}/postings?country=au&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
    );
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.content)) return unexpectedShape("{ content: [...] }");
    postings.push(...records(res.body.content));
    const total = typeof res.body.totalFound === "number" ? res.body.totalFound : 0;
    if (res.body.content.length < PAGE_SIZE || postings.length >= total) break;
  }

  let boardName: string | null = null;
  const jobs = postings.flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.id, posting.name, posting.visibility !== undefined && posting.visibility !== "PUBLIC");
    if (!valid) return [];
    const company = isRecord(posting.company) ? posting.company : {};
    boardName ??= stringOrNull(company.name);
    const place = isRecord(posting.location) ? posting.location : {};
    const country = stringOrNull(place.country)?.toUpperCase();
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob(
          { locations: [{ address: joinAddress(place.city, place.region, country), text: stringOrNull(place.fullLocation) }] },
          companyBoardId,
        ),
        ...withMetadata("smartrecruiters", posting, valid.title),
        applyUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(stringOrNull(company.identifier) ?? companyBoardId)}/${encodeURIComponent(valid.id)}`,
        updatedAt: jobDate(null, posting.releasedDate),
        raw: posting,
      },
    ];
  });
  return withCompanyName(jobs, [["board", boardName]]);
}

// The list has no descriptions; a posting's detail has the ad in sections. The company's own blurb is left out.
const SECTIONS = ["jobDescription", "qualifications", "additionalInformation"];

export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await getJsonRetrying(`${API}/${encodeURIComponent(companyBoardId)}/postings/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return unexpectedShape("{ jobAd: {...} }");
  const sections = isRecord(res.body.jobAd) && isRecord(res.body.jobAd.sections) ? res.body.jobAd.sections : {};
  const description = SECTIONS.flatMap((key) => {
    const section = sections[key];
    if (!isRecord(section)) return [];
    const text = stringOrNull(section.text);
    if (!text) return [];
    const title = stringOrNull(section.title);
    return [title ? `<h3>${title}</h3>${text}` : text];
  }).join("\n");
  return { ok: true, description: description || null };
}
