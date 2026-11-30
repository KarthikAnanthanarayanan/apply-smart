-- standard_titles.esco_synonyms: the occupation's ESCO labels, lower-cased, which its embedding uses as context. They
-- were the title_synonyms rows with source 'esco'; title_synonyms no longer records who linked a title.
alter table standard_titles add column esco_synonyms text[] not null default '{}';

update standard_titles s
set esco_synonyms = e.labels
from (
  select standard_title_id, array_agg(title order by title) as labels
  from title_synonyms
  where source = 'esco'
  group by standard_title_id
) e
where e.standard_title_id = s.id;

alter table title_synonyms drop column source;
