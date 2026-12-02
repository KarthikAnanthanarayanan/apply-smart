-- scoring_cache: the score and notes a user got for each scoring key (a company, title and ad, wherever it's posted),
-- under one reading of their profile and one version of the scoring prompt. An unchanged job is never sent to Gemini
-- again: its score and notes come from here. Rows go with the user.
create table scoring_cache (
  user_id        uuid not null references auth.users (id) on delete cascade,
  profile_hash   text not null,
  scoring_key    text not null,
  prompt_version int not null,
  score          smallint not null check (score between 0 and 100),
  matches        text[] not null default '{}',
  checks         text[] not null default '{}',
  created_at     timestamptz not null default now(),
  primary key (user_id, profile_hash, scoring_key, prompt_version)
);

-- Written and read by the backend only (service role).
alter table scoring_cache enable row level security;
