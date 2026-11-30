-- job_matches.status: what the user did with a match. Matches with no status are replaced when the profile changes.
alter table job_matches add column status text check (status in ('saved', 'applied', 'dismissed'));

-- Signed-in users set the status of their own matches, and nothing else on the row.
grant update (status) on job_matches to authenticated;
create policy "own matches: update" on job_matches for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
