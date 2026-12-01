import { isRecord } from "./http.js";

// The schema.org JobPosting objects in a page's JSON-LD scripts, whether alone, in a list or in an @graph.
export function jobPostings(html: string): Record<string, unknown>[] {
  const postings: Record<string, unknown>[] = [];
  for (const [, block] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(block!);
    } catch {
      continue;
    }
    const nodes = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data["@graph"]) ? data["@graph"] : [data];
    for (const node of nodes) {
      if (isRecord(node) && node["@type"] === "JobPosting") postings.push(node);
    }
  }
  return postings;
}
