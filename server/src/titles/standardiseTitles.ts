import { loadUnlinkedJobs } from "../../../database/queries/jobs.js";
import { countUnembeddedStandardTitles } from "../../../database/queries/standardTitles.js";
import { loadRecentlyUnmatched, loadUnmatched } from "../../../database/queries/unmatchedTitles.js";
import { saveRows } from "../../../database/queries/saveRows.js";
import { lookupStandardSynonyms, normaliseTitle, type TitleMapping } from "../../../database/queries/titleSynonyms.js";
import { classifyWithGemini } from "./classifyTitles.js";
import { linkBySimilarity } from "./similarity.js";
import { errorMessage } from "../shared/errors.js";
import { daysBefore } from "../shared/time.js";

const UNMATCHED_RETRY_DAYS = 7; // a title Gemini found nothing for is sent again after this long.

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
    return errorMessage(err);
  }
}

// Links every unlinked job: titles with known synonyms directly, the rest after Gemini classifies them.
export async function standardiseTitles(): Promise<string[]> {
  const errors: string[] = [];

  const jobIdsByTitle = groupByTitle(await loadUnlinkedJobs());
  if (jobIdsByTitle.size === 0) return errors;

  const titles = [...jobIdsByTitle.keys()];
  const mapping = await lookupStandardSynonyms(titles);
  // The titles Gemini found no standard title for within the last UNMATCHED_RETRY_DAYS.
  const recentlyUnmatched = await loadRecentlyUnmatched(
    titles.filter((title) => !mapping.has(title)),
    new Date(daysBefore(Date.now(), UNMATCHED_RETRY_DAYS)).toISOString(),
  );
  const misses = titles.filter(
    (title) => !mapping.has(title) && !recentlyUnmatched.has(title),
  );
  const known = mapping.size;

  // Standard titles are embedded by the nightly embed-missing step, which runs after this one.
  const unembeddedStandardTitles = await countUnembeddedStandardTitles();

  // Titles Gemini found nothing for before go back to Gemini, so similarity never overrules its "no match".
  const triedBefore = await loadUnmatched(misses);
  const untried = misses.filter((title) => !triedBefore.has(title));
  // With some standard titles unembedded the closest one found could be the wrong one, so Gemini takes them all.
  const { linked, uncertain } =
    unembeddedStandardTitles === 0
      ? await linkBySimilarity(untried, errors)
      : { linked: new Map<string, string[]>(), uncertain: untried };
  for (const [title, ids] of linked) mapping.set(title, ids);
  const forGemini = [...uncertain, ...misses.filter((t) => triedBefore.has(t))];

  let classified = 0;
  if (forGemini.length > 0) {
    for (const [title, ids] of await classifyWithGemini(forGemini, errors)) {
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
function groupByTitle(jobs: { id: string; title: string }[]): Map<string, string[]> {
  const jobIdsByTitle = new Map<string, string[]>();
  for (const job of jobs) {
    const title = normaliseTitle(job.title);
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
