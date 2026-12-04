-- A saved job keeps only what the pipeline reads of its board's data, as ingest now saves it (storedRaw): its ad's text,
-- the facts and content key read from it, and its source. The rest (metadata fields, places, closing dates) was read
-- into columns before the job was saved. Every embedding stays: the ad's text, and so each content key, is unchanged.
-- It rewrites every job once: longer than production's two-minute statement timeout allows.
set local statement_timeout = '20min';

with keep(keys) as (
  values (array['descriptionPlain', 'content', 'description', 'content_html', 'lists', 'additionalPlain', 'facts',
                'content_key', 'source'])
)
update jobs
set raw_data = raw_data - array(select jsonb_object_keys(raw_data - keep.keys))
from keep
where raw_data - keep.keys <> '{}';

-- Nothing reads when a custom title was first embedded.
alter table custom_titles drop column created_at;
