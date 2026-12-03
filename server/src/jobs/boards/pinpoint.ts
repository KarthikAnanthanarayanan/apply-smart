import {
  getJsonRetrying,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  webUrlOrNull,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { getText, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const boardUrl = (companyBoardId: string) => `https://${encodeURIComponent(companyBoardId)}.pinpointhq.com`;

// The ad's sections, each under its own heading.
const SECTIONS: [string, string | null][] = [
  ["description", null],
  ["key_responsibilities", "key_responsibilities_header"],
  ["skills_knowledge_expertise", "skills_knowledge_expertise_header"],
  ["benefits", "benefits_header"],
];

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJsonRetrying(`${boardUrl(companyBoardId)}/postings.json`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.data)) return unexpectedShape("{ data: [...] }");

  const jobs = records(res.body.data).flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.id, posting.title);
    if (!valid) return [];
    const place = isRecord(posting.location) ? posting.location : {};
    const description = SECTIONS.flatMap(([body, header]) => {
      const html = stringOrNull(posting[body]);
      if (!html) return [];
      const heading = header ? stringOrNull(posting[header]) : null;
      return [heading ? `<h3>${heading}</h3>${html}` : html];
    }).join("\n");
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob(
          { locations: [{ address: joinAddress(place.city, place.province, place.postal_code), text: stringOrNull(place.name) }] },
          companyBoardId,
        ),
        ...withMetadata("pinpoint", posting, valid.title),
        applyUrl: webUrlOrNull(posting.url),
        // Pinpoint gives no dates: a job is dated when first stored.
        updatedAt: jobDate(null),
        raw: { ...posting, description },
      },
    ];
  });
  return withCompanyName(jobs, [
    [
      "page",
      async () => {
        const html = await getText(boardUrl(companyBoardId));
        return html && pageName(html);
      },
    ],
  ]);
}
