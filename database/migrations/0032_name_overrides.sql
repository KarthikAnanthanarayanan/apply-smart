-- name_overrides: a company's name, for one whose board gives no usable name ("Careers", a legal entity, nothing).
-- The nightly sync and discovery use it before the board's own name.
create table name_overrides (
  company_id uuid primary key references companies (id) on delete cascade,
  name       text not null check (name = trim(name) and name <> '')
);
alter table name_overrides enable row level security; -- backend only: no browser access
grant select, insert, update, delete on name_overrides to service_role;
