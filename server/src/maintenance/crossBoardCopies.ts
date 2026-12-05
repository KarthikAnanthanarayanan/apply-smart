import { databasePool } from "../shared/database.js";

// One job an employer lists on two of its boards (a Workday tenant's careers site and its feed for job sites, or two
// boards while it moves between them) is one job: every copy but one is deleted, keeping the employer's own careers
// site's. Copies are the same employer, title and place; the copy kept is an employer's rather than an agency's, on a
// site that isn't a feed for job sites (broadbean, eQuest, private ads), on the board listing the most of its jobs,
// then the first company. Prosple's roles are left to prospleDuplicates.ts (a Prosple role is kept over an employer's
// copy). Ingest saves a dropped copy again the next night, unchanged, and this deletes it again before scoring.

export interface DeletedCopy {
  title: string;
  employer: string;
  kept_board: string;
  deleted_board: string;
}

export const CROSS_BOARD_COPIES_SQL = `
with copies as (
  select j.id, j.company_id, j.title, c.job_board || '/' || c.company_board_id as board, c.intermediary,
         c.company_board_id ~* '(broadbean|equest|private)' as feed_site,
         lower(regexp_replace(trim(coalesce(j.company_name, c.name)), '\\s+', ' ', 'g')) as employer,
         lower(regexp_replace(trim(j.title), '\\s+', ' ', 'g')) as title_key,
         lower(coalesce(j.city, '')) as city, lower(coalesce(j.state, '')) as state,
         count(*) over (partition by j.company_id) as company_jobs
  from jobs j join companies c on c.id = j.company_id
  where c.job_board <> 'prosple'
),
ranked as (
  select id, company_id, title, employer, board,
         first_value(company_id) over same_job as keeper,
         first_value(board) over same_job as kept_board
  from copies
  window same_job as (partition by employer, title_key, city, state
                      order by intermediary, feed_site, company_jobs desc, company_id)
)
delete from jobs j using ranked r
where j.id = r.id and r.company_id <> r.keeper
returning r.title, r.employer, r.kept_board, r.board as deleted_board`;

export async function deleteCrossBoardCopies(
  query: (text: string) => Promise<{ rows: DeletedCopy[] }> = (text) => databasePool().query<DeletedCopy>(text),
): Promise<DeletedCopy[]> {
  return (await query(CROSS_BOARD_COPIES_SQL)).rows;
}
