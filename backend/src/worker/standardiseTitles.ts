import { supabase } from "../queries/client.js";
import { saveRows } from "../queries/saveRows.js";
import {
  classifyWithGemini,
  type TitleMapping,
} from "../services/gemini/classifyTitles.js";

const PAGE_SIZE = 1_000;
const LOOKUP_BATCH_SIZE = 100; // titles per .in() filter, keeps the request URL short.

interface UnlinkedJob {
  id: string;
  title: string;
}

export async function standardiseTitles(): Promise<string[]> {
  const errors: string[] = [];

  // custom_title -> ["j1", "j2"...]
  const jobIdsByTitle = new Map<string, string[]>();
  for (const job of await loadUnlinkedJobs()) {
    const title = job.title.trim().toLowerCase();
    if (!title) continue;
    jobIdsByTitle.set(title, [...(jobIdsByTitle.get(title) ?? []), job.id]);
  }
  if (jobIdsByTitle.size === 0) return errors;

  const titles = [...jobIdsByTitle.keys()];
  const mapping = await lookupStandardSynoynms(titles);
  const misses = titles.filter((title) => !mapping.has(title)); // jobs that aren't already linked/attributed to a standard_title
  console.log(
    `Linking ${titles.length} distinct titles: ${mapping.size} in title_synonyms, ${misses.length} for Gemini`,
  );

  if (misses.length > 0) {
    for (const [title, ids] of await classifyWithGemini(misses, errors)) {
      mapping.set(title, ids); // put those custom_name : standard_title_ids back to the map
    }
  }

  // Combines title -> standard_title_ids AND title -> job_IDs INTO job_id : standard_title_id (FLAT_MAP)
  const links = [...mapping].flatMap(([title, standardTitleIds]) =>
    (jobIdsByTitle.get(title) ?? []).flatMap((job_id) =>
      standardTitleIds.map((standard_title_id) => ({
        job_id,
        standard_title_id,
      })),
    ),
  );
  const linkError = await saveRows(
    "job_standard_titles",
    links,
    "job_id,standard_title_id",
  );
  if (linkError) errors.push(`linking jobs failed: ${linkError}`);

  return errors;
}

// Gets all the jobs that aren't linked to a standard title so we can link them using AI attribution.
async function loadUnlinkedJobs(): Promise<UnlinkedJob[]> {
  const jobs: UnlinkedJob[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, title, job_standard_titles(job_id)")
      .is("job_standard_titles", null)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error)
      throw new Error(`Could not load unlinked jobs: ${error.message}`);

    jobs.push(
      ...data.map((row) => ({
        id: row.id as string,
        title: row.title as string,
      })),
    );
    if (data.length < PAGE_SIZE) break;
  }
  return jobs;
}

// takes in custom title and looks up standard title in table, custom_title : {standard_title_id1...}
async function lookupStandardSynoynms(titles: string[]): Promise<TitleMapping> {
  const mapping: TitleMapping = new Map();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("title_synonyms")
      .select("title, standard_title_id")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not look up title synonyms: ${error.message}`);

    for (const row of data) {
      const title = row.title as string;
      mapping.set(title, [
        ...(mapping.get(title) ?? []),
        row.standard_title_id as string,
      ]);
    }
  }
  return mapping;
}
