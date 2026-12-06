-- jobs.changed_at: when the job was saved new or different (ingest saves only changed rows, embedding fills its
-- vectors). profiles.scored_state: what the user's last full scoring run scored with (a key of its inputs and model) and
-- the averages it found, so a nightly run with the same key scores only the jobs changed since.
alter table jobs add column changed_at timestamptz not null default now();
create index jobs_changed_at_idx on jobs (changed_at);

-- Generated columns aren't worked out yet in a before trigger's new row, so they're left out of the comparison.
create function jobs_set_changed_at() returns trigger language plpgsql as $$
declare
  generated text[] := array(select attname from pg_attribute where attrelid = tg_relid and attgenerated <> '');
begin
  if tg_op = 'UPDATE' and to_jsonb(new) - generated = to_jsonb(old) - generated then return new; end if;
  new.changed_at := now();
  return new;
end $$;

create trigger jobs_changed_at before insert or update on jobs for each row execute function jobs_set_changed_at();

alter table profiles add column scored_state jsonb;
