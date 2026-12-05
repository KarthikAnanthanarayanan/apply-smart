-- A resume's file is stored as <user id>/<the name it was uploaded under>, so its path is its name and resumes needs no
-- file_name. The path stays once the file is deleted (after its parse): it's only the name then. A name is kept as
-- uploaded except that every character Storage won't take in a key (anything but letters, digits, space and
-- ._()!'&@,;$-) is written as its UTF-8 bytes, each =XX, and "=" itself as =3D: "Résumé.pdf" is "R=C3=A9sum=C3=A9.pdf"
-- (server/src/resumes/fileName.ts, which this matches). The encoded name is at most 255 characters, as a key's last
-- part can be no longer. A resume uploaded without a name keeps an empty one: "<user id>/".
--
-- Existing rows get the new path from their file_name. The files still stored under the old <user id>/<hash>.<ext>
-- paths are those of failed parses (a parsed file is deleted at once), which a new upload sends again; the nightly
-- cleanse deletes them with every other resume file no parse is waiting for (unneeded_resume_files).
update resumes r
set file_path = r.user_id || '/' || coalesce((
  select string_agg(e.part, '' order by e.i)
  from (
    select c.i, c.part, sum(length(c.part)) over (order by c.i) as upto
    from (
      select t.i,
             case when t.ch ~ '^[A-Za-z0-9 ._()!''&@,;$-]$' then t.ch
                  else regexp_replace(upper(encode(convert_to(t.ch, 'UTF8'), 'hex')), '(..)', '=\1', 'g') end as part
      from regexp_split_to_table(r.file_name, '') with ordinality as t (ch, i)
    ) c
  ) e
  where e.upto <= 255
), '');
alter table resumes
  alter column file_path set not null,
  drop column file_name;

-- At most a set number of uploads a user a day: those are their rows in resumes uploaded in the last 24 hours (each
-- upload is a row, kept at least that long by retire_older_resumes). A file read before and failed, uploaded again,
-- is a new row too, so the same file may have a failed row beside the one that's parsing or parsed: unique only among
-- those that didn't fail.
alter table profiles
  drop column parse_day,
  drop column parses_on_day;
drop function claim_resume_parse(uuid, int);
alter table resumes drop constraint resumes_user_id_file_hash_key;
create unique index resumes_user_file_hash_idx on resumes (user_id, file_hash) where parse_status <> 'failed';

-- Adds the user's upload as a new resume, parsing, and returns it with added true. The same file already there (not
-- failed) is returned instead, with added false: two uploads of a file at once make one row. Nothing is returned when
-- the user has uploaded p_limit resumes in the last 24 hours. One upload of a user's is counted at a time.
create function add_resume(p_user_id uuid, p_file_path text, p_file_hash text, p_limit int)
returns table (id uuid, file_path text, parse_status text, uploaded_at timestamptz, added boolean)
language plpgsql
volatile
set search_path = public
as $$
#variable_conflict use_column
begin
  perform pg_advisory_xact_lock(hashtextextended('add_resume ' || p_user_id::text, 0));
  return query
    select r.id, r.file_path, r.parse_status, r.uploaded_at, false from resumes r
    where r.user_id = p_user_id and r.file_hash = p_file_hash and r.parse_status <> 'failed';
  if found then
    return;
  end if;
  if (select count(*) from resumes r where r.user_id = p_user_id and r.uploaded_at > now() - interval '24 hours') >= p_limit then
    return;
  end if;
  return query
    insert into resumes as r (user_id, file_path, file_hash) values (p_user_id, p_file_path, p_file_hash)
    returning r.id, r.file_path, r.parse_status, r.uploaded_at, true;
end;
$$;
revoke execute on function add_resume(uuid, text, text, int) from public, anon, authenticated;
grant execute on function add_resume(uuid, text, text, int) to service_role;

-- Once a resume is the user's (parsed, or a parsed one uploaded again), the ones uploaded before it go: deleted when
-- uploaded over 24 hours ago, otherwise kept, failed and without their parse, only to count towards the day's uploads.
-- Returns their file paths whose files can go: those no resume still parsing uses.
create function retire_older_resumes(p_resume_id uuid)
returns setof text
language sql
volatile
set search_path = public
as $$
  with keep as (
    select user_id, uploaded_at from resumes where id = p_resume_id
  ),
  older as (
    select r.id, r.file_path, r.uploaded_at <= now() - interval '24 hours' as expired
    from resumes r, keep k
    where r.user_id = k.user_id and r.id <> p_resume_id and r.uploaded_at < k.uploaded_at
  ),
  deleted as (
    delete from resumes r using older o where r.id = o.id and o.expired returning r.file_path
  ),
  retired as (
    update resumes r set parse_status = 'failed', gemini_profile = null
    from older o where r.id = o.id and not o.expired
    returning r.file_path
  )
  select distinct g.file_path
  from (select file_path from deleted union all select file_path from retired) g
  where not exists (
    select 1 from resumes p, keep k
    where p.user_id = k.user_id and p.file_path = g.file_path and p.parse_status = 'parsing'
      and p.id <> p_resume_id and p.id not in (select id from older)
  );
$$;
revoke execute on function retire_older_resumes(uuid) from public, anon, authenticated;
grant execute on function retire_older_resumes(uuid) to service_role;

-- The files in the resumes bucket no parse is waiting for, stored or replaced over an hour ago: a resume's file is
-- needed only while it's parsing (a failed one uploaded again sends it again). For the nightly cleanse, which deletes
-- them: files a clean-up missed, those of deleted accounts, and those stored under the old <user id>/<hash> paths.
create function unneeded_resume_files()
returns setof text
language plpgsql
stable
set search_path = public
as $$
begin
  return query
    select o.name
    from storage.objects o
    where o.bucket_id = 'resumes'
      and coalesce(o.updated_at, o.created_at) < now() - interval '1 hour'
      and not exists (select 1 from resumes r where r.file_path = o.name and r.parse_status = 'parsing')
    order by o.name;
end;
$$;
revoke execute on function unneeded_resume_files() from public, anon, authenticated;
grant execute on function unneeded_resume_files() to service_role;
