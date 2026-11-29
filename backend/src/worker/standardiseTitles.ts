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

// Quickly links all jobs for a given companyId (missed ones are picked up by 4am Gemini CRON).
export async function linkKnownTitles(
  companyId: string,
): Promise<string | null> {
  try {
    const jobIdsByTitle = groupByTitle(await loadUnlinkedJobs(companyId)); // custom_title : ["jobId1"...]
    if (jobIdsByTitle.size === 0) return null;
    const mapping = await lookupStandardSynoynms([...jobIdsByTitle.keys()]); // custom_title : ["standardTitleId1", ...]
    return await saveLinks(mapping, jobIdsByTitle); // complex flatmapping, jobId1 : "standard_titleId1", jobId2 : "standard_titleId2" AND SAVED in job_standard_titles
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// A gemini infused version of the above as this contains an AI powered attribution matching to existing standard titles.
export async function standardiseTitles(): Promise<string[]> {
  const errors: string[] = [];

  const jobIdsByTitle = groupByTitle(await loadUnlinkedJobs());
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

  const linkError = await saveLinks(mapping, jobIdsByTitle);
  if (linkError) errors.push(`linking jobs failed: ${linkError}`);

  return errors;
}

// custom_title -> ["j1", "j2"...]
function groupByTitle(jobs: UnlinkedJob[]): Map<string, string[]> {
  const jobIdsByTitle = new Map<string, string[]>();
  for (const job of jobs) {
    const title = job.title.trim().toLowerCase();
    if (!title) continue;
    jobIdsByTitle.set(title, [...(jobIdsByTitle.get(title) ?? []), job.id]);
  }
  return jobIdsByTitle;
}

// Combines title -> standard_title_ids AND title -> job_IDs INTO job_id : standard_title_id (FLAT_MAP)
async function saveLinks(
  mapping: TitleMapping,
  jobIdsByTitle: Map<string, string[]>,
): Promise<string | null> {
  const links = [...mapping].flatMap(([title, standardTitleIds]) =>
    (jobIdsByTitle.get(title) ?? []).flatMap((job_id) =>
      standardTitleIds.map((standard_title_id) => ({
        job_id,
        standard_title_id,
      })),
    ),
  );
  return saveRows("job_standard_titles", links, "job_id,standard_title_id");
}

// Gets all the jobs (or one company's jobs) that aren't linked to a standard title yet.
async function loadUnlinkedJobs(companyId?: string): Promise<UnlinkedJob[]> {
  const jobs: UnlinkedJob[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from("jobs")
      .select("id, title, job_standard_titles(job_id)")
      .is("job_standard_titles", null);
    if (companyId) query = query.eq("company_id", companyId);
    const { data, error } = await query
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
