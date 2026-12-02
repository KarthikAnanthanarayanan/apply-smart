// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// PATH 2: Custom titles (job titles and user roles) are embedded:
// -> new title, not yet in title_synonyms
//      "Senior Backend Engineer" -> normalised -> "senior backend engineer"
// -> titleText
//      "task: search result | query: senior backend engineer"
// -> embedding model
//      vector -> saved in titles.embedding (once ever)

// "task: search result | query: senior backend engineer"
export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}
