-- Every company is synced every night again: the adaptive schedule (0115) is gone, and with it the columns it kept.
alter table companies drop column changed_at;
alter table companies drop column next_sync_at;
