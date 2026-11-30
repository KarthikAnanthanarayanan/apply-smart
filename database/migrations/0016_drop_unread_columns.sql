-- Columns nothing reads:
-- jobs.country: always "Australia", since ingestion keeps only Australian jobs.
-- profiles.country: never written; profiles are Australian, with state checked against Australia's.
-- settings.updated_at and title_embeddings.embedded_at: written once, never read.
alter table jobs             drop column country;
alter table profiles         drop column country;
alter table settings         drop column updated_at;
alter table title_embeddings drop column embedded_at;
