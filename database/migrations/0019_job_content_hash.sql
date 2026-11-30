-- jobs.content_hash: a hash of the row as ingestion last saved it. Ingestion skips saving a job whose hash hasn't
-- changed, because every rewrite recomputes jobs.search and adds entries to its GIN and HNSW indexes.
alter table jobs add column content_hash text;
