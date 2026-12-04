// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// gemini-embedding-2 takes no task type: the task is a prefix on the text instead (ai.google.dev/gemini-api/docs/embeddings,
// "Task types with Embeddings 2"). Each prefix below stands for the task type gemini-embedding-001 would be given.

// SEMANTIC_SIMILARITY, the same on both sides: job titles (jobs.title_embedding, without stage and seniority words:
// baseTitle) and the titles users want (custom_titles), each a normalised title.
//   "task: sentence similarity | query: senior backend engineer"
export function similarityText(title: string): string {
  return `task: sentence similarity | query: ${title}`;
}

// RETRIEVAL_QUERY: a profile (profiles.profile_embedding), the query that finds the ads of the jobs it suits.
//   "task: search result | query: Level: entry ..."
export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

// RETRIEVAL_DOCUMENT: a job's ad (jobs.content_embedding), its title with its cleaned ad.
//   "title: Graduate Nurse | text: About the role ..."
export function documentText(title: string, text: string): string {
  return `title: ${title} | text: ${text}`;
}
