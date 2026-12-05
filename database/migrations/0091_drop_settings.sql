-- Nothing reads settings any more: the match model's weights are a versioned constant in the code
-- (server/src/matching/weights.ts, which npm run calibrate -- --retrain writes), and weekly discovery always searches
-- Common Crawl's newest snapshot (saving the companies it finds is idempotent), so it keeps no last snapshot.
drop table settings;
