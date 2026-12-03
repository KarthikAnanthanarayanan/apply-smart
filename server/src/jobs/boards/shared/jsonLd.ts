import { elements } from "./html.js";
import { isRecord } from "./http.js";

export function* jsonLdNodes(html: string): Generator<unknown> {
  for (const { open, inner } of elements(html, "script")) {
    if (inner === null || !/application\/ld\+json/i.test(open)) continue;
    let data: unknown;
    try {
      data = JSON.parse(inner);
    } catch {
      continue;
    }
    if (Array.isArray(data)) yield* data;
    else if (isRecord(data) && Array.isArray(data["@graph"])) yield* data["@graph"];
    else yield data;
  }
}

// The schema.org JobPosting objects in a page's JSON-LD scripts, whether alone, in a list or in an @graph.
export function jobPostings(html: string): Record<string, unknown>[] {
  const postings: Record<string, unknown>[] = [];
  for (const node of jsonLdNodes(html)) {
    if (isRecord(node) && node["@type"] === "JobPosting") postings.push(node);
  }
  return postings;
}

// A JobPosting given as microdata (itemscope itemtype="http://schema.org/JobPosting", as SuccessFactors' career sites
// give theirs), shaped like its JSON-LD: title, hiringOrganization, datePosted, employmentType, description and
// jobLocation's address. Null when the page has none.
export function microdataPosting(html: string): Record<string, unknown> | null {
  if (!/\bitemtype\s*=\s*["']https?:\/\/schema\.org\/JobPosting["']/i.test(html)) return null;
  const props = new Map<string, string>();
  // <meta itemprop="x" content="y">, and <span itemprop="x">y</span> with text only: the first of each.
  for (const match of html.matchAll(/<([a-z][a-z0-9]*)\b([^<>]*)>([^<]*)/gi)) {
    const attrs = match[2]!;
    const name = attrs.match(/\bitemprop\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!name || props.has(name)) continue;
    const content = attrs.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1] ?? (match[1]!.toLowerCase() === "meta" ? "" : match[3]!);
    if (content.trim()) props.set(name, content.trim());
  }
  let description: string | null = null;
  for (const tag of ["div", "span", "section", "td"]) {
    for (const { open, inner } of elements(html, tag)) {
      if (inner !== null && /\bitemprop\s*=\s*["']description["']/i.test(open)) {
        description = inner;
        break;
      }
    }
    if (description !== null) break;
  }
  // SuccessFactors careers sites mark up the place and employer but not the title: the page's heading is the title.
  return {
    "@type": "JobPosting",
    title: props.get("title") ?? null,
    hiringOrganization: props.get("hiringOrganization") ?? props.get("name") ?? null,
    datePosted: props.get("datePosted") ?? null,
    employmentType: props.get("employmentType") ?? null,
    description,
    jobLocation: {
      address: {
        addressLocality: props.get("addressLocality") ?? null,
        addressRegion: props.get("addressRegion") ?? null,
        postalCode: props.get("postalCode") ?? null,
        addressCountry: props.get("addressCountry") ?? null,
      },
    },
  };
}

// A Dayforce ad (jobs.dayforcehcm.com/{locale}/{client}/{board}/jobs/{id}) shaped like its JSON-LD: the page is drawn
// by script from the job data its Next.js payload carries, with the client's name for the employer. Null on any other
// page.
export function dayforcePosting(html: string): Record<string, unknown> | null {
  if (!html.includes('id="__NEXT_DATA__"')) return null;
  for (const { open, inner } of elements(html, "script")) {
    if (inner === null || !/\bid\s*=\s*["']__NEXT_DATA__["']/i.test(open)) continue;
    let data: unknown;
    try {
      data = JSON.parse(inner);
    } catch {
      return null;
    }
    const props = isRecord(data) && isRecord(data.props) && isRecord(data.props.pageProps) ? data.props.pageProps : null;
    const job = props && isRecord(props.jobData) ? props.jobData : null;
    if (!job || typeof job.jobTitle !== "string" || typeof job.jobPostingId !== "number") return null;
    const state = isRecord(props!.dehydratedState) && Array.isArray(props!.dehydratedState.queries) ? props!.dehydratedState.queries : [];
    const client = state
      .map((query) => (isRecord(query) && isRecord(query.state) && isRecord(query.state.data) ? query.state.data : null))
      .find((board) => typeof board?.candidateCorrespondenceClientName === "string");
    const content = isRecord(job.jobPostingContent) ? job.jobPostingContent : {};
    const description = [content.jobDescriptionHeader, content.jobDescription, content.jobDescriptionFooter]
      .filter((part): part is string => typeof part === "string" && part.trim() !== "")
      .join("\n");
    const places = Array.isArray(job.postingLocations) ? job.postingLocations.filter(isRecord) : [];
    return {
      "@type": "JobPosting",
      title: job.jobTitle,
      hiringOrganization: client?.candidateCorrespondenceClientName ?? null,
      datePosted: typeof job.postingStartTimestampUTC === "string" ? job.postingStartTimestampUTC : null,
      description: description || null,
      jobLocation: places.map((place) => ({
        address: {
          addressLocality: place.cityName ?? null,
          addressRegion: place.stateCode ?? null,
          addressCountry: place.isoCountryCode ?? null,
        },
      })),
    };
  }
  return null;
}
