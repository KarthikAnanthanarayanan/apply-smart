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
