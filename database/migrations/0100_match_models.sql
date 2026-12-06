-- The match model's weights as the nightly recalibration saves them (server/src/matching/retrainFromUsers.ts): a row
-- a version, saved only when it makes no more mistakes than the one in use. Scoring uses the newest row when its
-- version is above the one in server/src/matching/matchFormula.ts (MODEL), and that one otherwise. trained_at is
-- when it was learned: the next recalibration counts users' feedback from then.
create table match_models (
  version        int primary key check (version > 0),
  trained_at     timestamptz not null default now(),
  starting_point double precision not null,
  weights        jsonb not null check (jsonb_typeof(weights) = 'object')
);
alter table match_models enable row level security; -- backend only: no browser access
revoke all on match_models from anon, authenticated;
grant select, insert on match_models to service_role;
