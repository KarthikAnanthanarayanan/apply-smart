import {
  getJsonRetrying,
  postJson,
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
import { getText, hiringOrganization, jobPageOn, pageName, withCompanyName } from "./shared/names.js";
import { joinAddress, placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await getJsonRetrying(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(companyBoardId)}`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    // isListed is false for privately listed jobs (internal hires etc.).
    const valid = validJob(job.id, job.title, job.isListed === false);
    if (!valid) return [];
    // The primary location, then the secondary ones: each { location, address: { postalAddress } }.
    const locations = [job, ...records(job.secondaryLocations)].map((entry) => {
      const address = isRecord(entry.address) && isRecord(entry.address.postalAddress) ? entry.address.postalAddress : {};
      return {
        address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
        text: stringOrNull(entry.location),
      };
    });
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations }, companyBoardId),
        // isRemote is also true for hybrid jobs, so use workplaceType.
        ...withMetadata("ashby", job, valid.title),
        applyUrl: stringOrNull(job.jobUrl),
        // Ashby gives only publishedAt, the posting date.
        updatedAt: jobDate(null, job.publishedAt),
        raw: job,
      },
    ];
  });
  // The posting API has no organisation name. A job's page names its hiring organisation in its JSON-LD, the hosted
  // board's GraphQL API names the organisation, and the board's page is titled "Lorikeet Jobs".
  const jobPage = jobPageOn(jobs, "jobs.ashbyhq.com");
  return withCompanyName(jobs, [
    [
      "hiring organisation",
      jobPage &&
        (async () => {
          const html = await getText(jobPage);
          return html && hiringOrganization(html);
        }),
    ],
    [
      "board",
      async () => {
        const res = await postJson("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiOrganizationFromHostedJobsPageName", {
          operationName: "ApiOrganizationFromHostedJobsPageName",
          variables: { organizationHostedJobsPageName: companyBoardId, searchContext: "JobBoard" },
          query:
            "query ApiOrganizationFromHostedJobsPageName($organizationHostedJobsPageName: String!, $searchContext: OrganizationSearchContext) { organization: organizationFromHostedJobsPageName(organizationHostedJobsPageName: $organizationHostedJobsPageName, searchContext: $searchContext) { name } }",
        });
        if (!res.ok || !isRecord(res.body) || !isRecord(res.body.data)) return null;
        return isRecord(res.body.data.organization) ? stringOrNull(res.body.data.organization.name) : null;
      },
    ],
    [
      "page",
      async () => {
        const html = await getText(`https://jobs.ashbyhq.com/${encodeURIComponent(companyBoardId)}`);
        return html && pageName(html);
      },
    ],
  ]);
}
