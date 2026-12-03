import {
  getJson,
  getJsonRetrying,
  isRecord,
  jobDate,
  records,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { cleanName, getText, pageName, spelledName, withCompanyName, wordKey } from "./shared/names.js";
import { placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const boardUrl = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(companyBoardId)}`;
  const res = await getJsonRetrying(`${boardUrl}/jobs?content=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.title);
    if (!valid) return [];
    const location = isRecord(job.location) ? stringOrNull(job.location.name) : null;
    const sharedId =
      typeof job.internal_job_id === "number" && Number.isFinite(job.internal_job_id)
        ? String(job.internal_job_id)
        : stringOrNull(job.internal_job_id);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // An office's address, then its name: { name: "Remote Australia" } has no address.
        ...placeJob(
          {
            locations: [{ text: location }],
            offices: records(job.offices).map((office) => ({
              address: stringOrNull(office.location),
              text: stringOrNull(office.name),
            })),
          },
          companyBoardId,
        ),
        // Greenhouse has no remote field, only the location's text: "Remote - Australia".
        ...withMetadata("greenhouse", job, valid.title),
        applyUrl: stringOrNull(job.absolute_url),
        // updated_at moves when the job is edited or reposted; first_published is the original posting date.
        updatedAt: jobDate(job.updated_at, job.first_published),
        // One job posted on several of an organisation's boards ("ogilvy", "ogilvyaus") keeps this id.
        sharedId: sharedId ? `greenhouse:${sharedId}` : null,
        raw: job,
      },
    ];
  });
  // Greenhouse's job pages have no JSON-LD. Each job gives the board's company_name; the board's info has it too
  // ({ name: "Bellroy" }), and its hosted page is titled "Jobs at Bellroy".
  return withCompanyName(jobs, [
    [
      "board",
      records(res.body.jobs)
        .map((job) => stringOrNull(job.company_name))
        .find(Boolean),
    ],
    [
      "board",
      async () => {
        const info = await getJson(boardUrl);
        return info.ok && isRecord(info.body) ? stringOrNull(info.body.name) : null;
      },
    ],
    [
      "page",
      async () => {
        const html = await getText(`https://job-boards.greenhouse.io/${encodeURIComponent(companyBoardId)}`);
        return html && pageName(html);
      },
    ],
    // A board named for its use ("Teneo external feed for LinkedIn", "Third-Party Job Posts") still says the company
    // in its own text: the words of its name or a job's introduction that spell the start of its id.
    ["board", boardIdIn(res.body.jobs, companyBoardId)],
  ]);
}

function boardIdIn(jobs: unknown[], companyBoardId: string): string | null {
  const texts = records(jobs)
    .slice(0, 3)
    .flatMap((job) => [stringOrNull(job.company_name), introduction(stringOrNull(job.content))]);
  return spelledName(texts, wordKey(companyBoardId), true);
}

// A job's content (entity-encoded HTML) as text, its first 500 characters: the introduction, where a company says
// who it is.
function introduction(content: string | null): string | null {
  return cleanName(cleanName(content)?.replace(/<[^>]*>/g, " "))?.slice(0, 500) ?? null;
}
