-- title_synonyms.rank: 1 to 5, as many standard titles as a title is linked to. The live database already had this
-- constraint without a migration; recorded here so a fresh database has it.
alter table title_synonyms drop constraint if exists title_synonyms_rank_check;
alter table title_synonyms add constraint title_synonyms_rank_check check (rank between 1 and 5);
