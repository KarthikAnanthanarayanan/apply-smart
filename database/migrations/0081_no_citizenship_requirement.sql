-- Citizenship no longer caps a score or shows as a blocker, and jobFacts no longer reads it from ads: drop the fact
-- saved jobs keep, and the cap from the match_formula setting (its schema no longer has one, so it would be refused).
-- The embedding triggers keep every embedding: no job's title, content_key or summary changes.
update jobs set raw_data = raw_data #- '{facts,citizenship}' where raw_data->'facts' ? 'citizenship';
update settings set value = value - 'citizenshipCap' where key = 'match_formula' and value ? 'citizenshipCap';
