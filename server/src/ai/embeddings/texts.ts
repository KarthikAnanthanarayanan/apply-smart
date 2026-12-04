// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// PATH 2: Custom titles (job titles and user roles) are embedded:
// -> new title, not yet in custom_titles (a user's role) or on a job with the same normalised title
//      "Senior Backend Engineer" -> normalised -> "senior backend engineer"
// -> titleText
//      "task: search result | query: senior backend engineer"
// -> embedding model
//      vector -> saved in custom_titles.embedding or jobs.title_embedding (once ever)

// "task: search result | query: senior backend engineer"
export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

// A job's content and a profile are embedded as a document and the query that finds it: a profile is closest to the
// ads of the jobs it suits.
// "title: Graduate Nurse | text: About the role ..."
export function documentText(title: string, text: string): string {
  return `title: ${title} | text: ${text}`;
}
