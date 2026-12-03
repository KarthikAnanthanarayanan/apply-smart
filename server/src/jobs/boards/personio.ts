import { XMLParser } from "fast-xml-parser";
import { getTextRetrying, isRecord, jobDate, records, stringOrNull, validJob, type AtsJob, type FetchJobsResult } from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { placeJob } from "../location/normalise.js";

const DOMAINS = ["jobs.personio.com", "jobs.personio.de"] as const;
const boardUrl = (companyBoardId: string, domain: string) => `https://${encodeURIComponent(companyBoardId)}.${domain}`;

const parser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ["position", "office", "jobDescription"].includes(name),
});

// The company's feed on jobs.personio.com, else on jobs.personio.de. A company on neither answers 404, or with a
// "Page Not Found" HTML page, never the feed.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  let feed: { positions: Record<string, unknown>[]; domain: string } | null = null;
  for (const domain of DOMAINS) {
    const res = await getTextRetrying(`${boardUrl(companyBoardId, domain)}/xml?language=en`);
    if (!res.ok) {
      if (res.status === 404) continue;
      return res;
    }
    const positions = readFeed(res.text);
    if (positions) {
      feed = { positions, domain };
      break;
    }
  }
  if (!feed) return { ok: false, reason: "board not found (404)", status: 404 };

  const { domain } = feed;
  const jobs = feed.positions.flatMap((position): AtsJob[] => {
    const valid = validJob(stringOrNull(position.id), stringOrNull(position.name));
    if (!valid) return [];
    const extra = isRecord(position.additionalOffices) ? position.additionalOffices.office : [];
    const offices = [...(Array.isArray(position.office) ? position.office : []), ...(Array.isArray(extra) ? extra : [])]
      .map((office) => stringOrNull(office))
      .filter((office): office is string => office !== null);
    const sections = records(isRecord(position.jobDescriptions) ? position.jobDescriptions.jobDescription : []);
    const description = sections
      .flatMap((section) => {
        const html = stringOrNull(section.value);
        if (!html) return [];
        const heading = stringOrNull(section.name);
        return [heading ? `<h3>${heading}</h3>${html}` : html];
      })
      .join("\n");
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations: offices.map((office) => ({ text: office })) }, companyBoardId),
        ...withMetadata("personio", position, valid.title),
        applyUrl: `${boardUrl(companyBoardId, domain)}/job/${encodeURIComponent(valid.id)}?language=en`,
        updatedAt: jobDate(null, position.createdAt),
        raw: { ...position, description, domain },
      },
    ];
  });
  const subcompany = feed.positions.map((position) => stringOrNull(position.subcompany)).find(Boolean) ?? null;
  return withCompanyName(jobs, [
    [
      "page",
      async () => {
        const html = await getText(boardUrl(companyBoardId, domain));
        return html && pageName(html);
      },
    ],
    ["board", subcompany],
  ]);
}

// The feed's positions, or null when the text isn't Personio's feed.
export function readFeed(text: string): Record<string, unknown>[] | null {
  if (!/<workzag-jobs[\s>]/.test(text)) return null;
  let parsed: unknown;
  try {
    parsed = parser.parse(text);
  } catch {
    return null;
  }
  const root = isRecord(parsed) ? parsed["workzag-jobs"] : null;
  if (root === "") return [];
  return isRecord(root) ? records(root.position) : null;
}
