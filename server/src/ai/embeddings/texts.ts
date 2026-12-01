const MAX_SYNONYMS = 30; // ESCO synonyms included as context for a standard title

// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// PATH 1: StandardTitles are embedded:
// -> standard_titles
//      name: "software developer"
//      esco_synonyms: {"programmer", "coder", …}
// -> standardTitleText
//      "title: software developer | text: software developer. Also called: programmer, coder, …"
// -> embedding model
//      vector

// "title: Software developer | text: Software developer. Also called: programmer, ..."
export function standardTitleText(name: string, synonyms: string[]): string {
  const others = synonyms
    .filter((s) => s !== name.toLowerCase())
    .slice(0, MAX_SYNONYMS);
  const text =
    others.length > 0 ? `${name}. Also called: ${others.join(", ")}` : name;
  return `title: ${name} | text: ${text}`;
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
