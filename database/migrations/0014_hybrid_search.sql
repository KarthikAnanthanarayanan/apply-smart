-- jobs.company_name: a copy of companies.name, set by ingestion, so the generated search column can include it.
alter table jobs add column company_name text;
update jobs j set company_name = c.name from companies c where c.id = j.company_id;

-- jobs.search: full-text search over the title (weight A), company (B) and description (C). The description is
-- whichever field the board stores it in; HTML tags aren't indexed, including Greenhouse's escaped ones ("&lt;p&gt;").
alter table jobs add column search tsvector generated always as (
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(company_name, '')), 'B') ||
  setweight(to_tsvector('english', replace(replace(replace(left(coalesce(
    raw_data ->> 'descriptionPlain',
    raw_data ->> 'content',
    raw_data ->> 'description',
    raw_data ->> 'content_html',
    ''
  ), 20000), '&lt;', '<'), '&gt;', '>'), '&amp;', '&')), 'C')
) stored;
create index jobs_search_idx on jobs using gin (search);

-- search_matches: searches one user's job_matches by p_query, combining full-text rank with similarity between each job's
-- embedding and p_query_embedding (the query embedded by the caller, as "[0.1,...]"; null searches text only).
-- Each method ranks the user's matches and the ranks are fused (reciprocal rank fusion), so a job found both ways comes
-- first. Vector results below p_min_similarity are left out, so a query with no good match returns nothing.
create function search_matches(
  p_user_id         uuid,
  p_query           text,
  p_query_embedding text default null,
  p_limit           int default 20,
  p_min_similarity  float8 default 0.5
)
returns table (
  job_id         uuid,
  title          text,
  company_name   text,
  city           text,
  state          text,
  remote         boolean,
  apply_url      text,
  match_score    smallint,
  status         text,
  gemini_reasons text[],
  gemini_checks  text[],
  text_rank      float4,
  similarity     float8,
  score          float8
)
language sql
stable
set search_path = public, extensions
as $$
  with mine as (
    select m.*
    from job_matches m
    -- Signed-in callers only ever search their own matches (RLS also enforces this); the backend passes any user.
    where m.user_id = p_user_id and (auth.uid() is null or auth.uid() = p_user_id)
  ),
  q as (
    select websearch_to_tsquery('english', coalesce(p_query, '')) as tsq,
           p_query_embedding::extensions.vector as embedding
  ),
  text_hits as (
    select j.id, ts_rank_cd(j.search, q.tsq) as text_rank,
           row_number() over (order by ts_rank_cd(j.search, q.tsq) desc) as position
    from mine join jobs j on j.id = mine.job_id cross join q
    where j.search @@ q.tsq
  ),
  vector_hits as (
    select j.id, 1 - (j.embedding <=> q.embedding) as similarity,
           row_number() over (order by j.embedding <=> q.embedding) as position
    from mine join jobs j on j.id = mine.job_id cross join q
    where q.embedding is not null and j.embedding is not null
      and 1 - (j.embedding <=> q.embedding) >= p_min_similarity
  )
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url,
         mine.match_score, mine.status, mine.gemini_reasons, mine.gemini_checks,
         coalesce(t.text_rank, 0), v.similarity,
         coalesce(1.0 / (60 + t.position), 0) + coalesce(1.0 / (60 + v.position), 0) as score
  from mine
  join jobs j on j.id = mine.job_id
  left join text_hits t on t.id = j.id
  left join vector_hits v on v.id = j.id
  where t.id is not null or v.id is not null
  order by score desc, mine.match_score desc
  limit p_limit;
$$;

revoke execute on function search_matches(uuid, text, text, int, float8) from public, anon;
grant execute on function search_matches(uuid, text, text, int, float8) to authenticated, service_role;
