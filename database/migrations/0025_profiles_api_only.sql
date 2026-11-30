-- Profiles are written through the API (POST /api/v1/profile/confirm and /api/v1/details), which validates them and
-- limits their size. Written straight through the Data API they skipped both, and wanted_roles goes into every nightly
-- match. The browser keeps reading its own profile.
drop policy "own profile: insert" on profiles;
drop policy "own profile: update" on profiles;
revoke insert, update on profiles from authenticated;
