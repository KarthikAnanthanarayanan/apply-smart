-- resumes.parse_status: uploads are parsed by the parse-resume queue, so the frontend shows progress from here.
-- parse_error is the reason shown to the user when parsing failed ("No text was found in the file...").
alter table resumes add column parse_status text not null default 'parsing'
  check (parse_status in ('parsing', 'ready', 'failed'));
alter table resumes add column parse_error text;
alter table resumes add constraint resumes_parse_error_when_failed
  check ((parse_status = 'failed') = (parse_error is not null));

update resumes set parse_status = 'ready' where gemini_profile is not null;
