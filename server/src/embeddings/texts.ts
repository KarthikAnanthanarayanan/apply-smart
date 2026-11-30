const MAX_SYNONYMS = 30; // ESCO synonyms included as context for a standard title

// gemini-embedding-2 takes the task as a text prefix instead of a task type: searches are embedded as queries and what
// they find as documents, so a query and its best document land close together.

export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

function documentText(title: string, text: string): string {
  return `title: ${title} | text: ${text}`;
}

// Job titles are the queries that find their standard titles.
export function titleText(title: string): string {
  return queryText(title);
}

export function standardTitleText(name: string, synonyms: string[]): string {
  const others = synonyms.filter((s) => s !== name.toLowerCase()).slice(0, MAX_SYNONYMS);
  return documentText(name, others.length > 0 ? `${name}. Also called: ${others.join(", ")}` : name);
}

// pgvector reads "[0.1,0.2]"; PostgREST sends it as text.
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}
