-- A failed parse keeps no reason: the page asks for the resume again whatever went wrong, and the worker logs why.
alter table resumes
  drop constraint resumes_parse_error_when_failed,
  drop column parse_error;
