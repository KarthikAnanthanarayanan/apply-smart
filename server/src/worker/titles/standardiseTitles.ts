import { supabase } from "../../../../database/queries/client.js";
import { saveRows } from "../../../../database/queries/saveRows.js";
import { lookupStandardSynonyms, type TitleMapping } from "../../../../database/queries/titleSynonyms.js";
import { embedStandardTitles } from "../../embeddings/embeddings.js";
import { classifyWithGemini } from "../../services/gemini/classifyTitles.js";
import { linkBySimilarity } from "./similarity.js";

const PAGE_SIZE = 1_000;
const LOOKUP_BATCH_SIZE = 100; // titles per .in() filter, keeps the request URL short.
const UNMATCHED_RETRY_DAYS = 7; // a title Gemini found nothing for is sent again after this long.

interface UnlinkedJob {
  id: string;
  title: string;
}

// Quickly links a company's jobs to the standard titles their titles already have (the rest wait for tag-job-titles).
export async function linkKnownTitles(
  companyId: string,
): Promise<string | null> {
  try {
    const jobIdsByTitle = groupByTitle(await loadUnlinkedJobs(companyId)); // custom_title : ["jobId1"...]
    if (jobIdsByTitle.size === 0) return null;
    const mapping = await lookupStandardSynonyms([...jobIdsByTitle.keys()]); // custom_title : ["standardTitleId1", ...]
    return await saveLinks(mapping, jobIdsByTitle); // saves one job_standard_titles row per (job, standard title)
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// Links every unlinked job: titles with known synonyms directly, the rest after Gemini classifies them.
export async function standardiseTitles(useBatchApi = false): Promise<string[]> {
  const errors: string[] = [];

  const jobIdsByTitle = groupByTitle(await loadUnlinkedJobs());
  if (jobIdsByTitle.size === 0) return errors;

  const titles = [...jobIdsByTitle.keys()];
  const mapping = await lookupStandardSynonyms(titles);
  const recentlyUnmatched = await loadRecentlyUnmatched(
    titles.filter((title) => !mapping.has(title)),
  );
  const misses = titles.filter(
    (title) => !mapping.has(title) && !recentlyUnmatched.has(title),
  );
  const known = mapping.size;

  // New standard titles (from the ESCO script) need embeddings before titles can be matched to them.
  const standardEmbeddings = await embedStandardTitles();
  for (const warning of standardEmbeddings.errors) console.warn(warning); // not fatal: Gemini tags the titles instead

  // Titles Gemini found nothing for before go back to Gemini, so similarity never overrules its "no match".
  const triedBefore = await loadUnmatched(misses);
  const untried = misses.filter((title) => !triedBefore.has(title));
  // With some standard titles unembedded the closest one found could be the wrong one, so Gemini takes them all.
  const { linked, uncertain } =
    standardEmbeddings.errors.length === 0
      ? await linkBySimilarity(untried, errors)
      : { linked: new Map<string, string[]>(), uncertain: untried };
  for (const [title, ids] of linked) mapping.set(title, ids);
  const forGemini = [...uncertain, ...misses.filter((t) => triedBefore.has(t))];

  let classified = 0;
  if (forGemini.length > 0) {
    for (const [title, ids] of await classifyWithGemini(
      forGemini,
      errors,
      useBatchApi,
    )) {
      mapping.set(title, ids); // put those custom_name : standard_title_ids back to the map
      classified++;
    }
  }

  const linkError = await saveLinks(mapping, jobIdsByTitle);
  if (linkError) errors.push(`linking jobs failed: ${linkError}`);
  console.log(
    `Tagged ${mapping.size}/${titles.length} distinct titles: ${known} from title_synonyms, ${linked.size}/${misses.length} by similarity, ${classified}/${forGemini.length} by Gemini, ${recentlyUnmatched.size} skipped as unmatched this week`,
  );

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

// The titles Gemini found no standard title for within the last UNMATCHED_RETRY_DAYS.
async function loadRecentlyUnmatched(titles: string[]): Promise<Set<string>> {
  const since = new Date(
    Date.now() - UNMATCHED_RETRY_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const recent = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("unmatched_titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE))
      .gte("last_tried", since);
    if (error)
      throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) recent.add(row.title as string);
  }
  return recent;
}

// The titles Gemini has ever found no standard title for.
async function loadUnmatched(titles: string[]): Promise<Set<string>> {
  const unmatched = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("unmatched_titles")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not load unmatched titles: ${error.message}`);
    for (const row of data) unmatched.add(row.title as string);
  }
  return unmatched;
}
