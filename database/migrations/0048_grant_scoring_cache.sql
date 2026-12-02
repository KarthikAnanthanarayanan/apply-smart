-- scoring_cache: backend only, like titles: RLS on with no policies, and no grant to authenticated.
grant select, insert, update, delete on scoring_cache to service_role;
