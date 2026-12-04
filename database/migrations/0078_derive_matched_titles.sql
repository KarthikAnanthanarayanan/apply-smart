-- Nothing reads job_matches.matched_title, job_matches.profile_hash or profiles.last_scoring_ok any more, so the SQL
-- that did stops too, before 0079 drops them.

-- A removed title's matches are the ones whose job title is nearest it of all the user's titles before the save
-- (removed and remaining), as scoring picked the title for each match. Those no remaining title reaches at the cutoff
-- go, unless applied; the scoring run the save queues grades the rest.
create or replace function remove_title_matches(
  p_user_id    uuid,
  p_removed    text[],
  p_remaining  text[],
  p_cutoff     real
)
returns int
language sql
set search_path = public, extensions
as $$
  with found as (
    select m.job_id
    from job_matches m
    join jobs j on j.id = m.job_id
    where m.user_id = p_user_id
      and m.applied_at is null
      and (
        select r.title
        from custom_titles r
        where r.title = any (p_removed || p_remaining)
        order by j.title_embedding <=> r.embedding, r.title
        limit 1
      ) = any (p_removed)
      and not exists (
        select 1
        from custom_titles r
        where r.title = any (p_remaining)
          and 1 - (j.title_embedding <=> r.embedding) >= p_cutoff
      )
  ),
  deleted as (
    delete from job_matches m
    using found f
    where m.user_id = p_user_id and m.job_id = f.job_id
    returning 1
  )
  select count(*)::int from deleted;
$$;

-- The backfill of matched_title, and stale matches by profile hash: no caller left.
drop function fill_matched_titles();
drop function stale_matches(uuid, text);
