-- Back to the companies schema: each override becomes its company's name, with the copy on its jobs, and the nightly
-- sync now only replaces a placeholder name (the board id or its tidied form), so a name set properly stays.
update companies c set name = o.name from name_overrides o where o.company_id = c.id and c.name <> o.name;
update jobs j set company_name = o.name
from name_overrides o
where o.company_id = j.company_id and j.company_name is distinct from o.name;
drop table name_overrides;
