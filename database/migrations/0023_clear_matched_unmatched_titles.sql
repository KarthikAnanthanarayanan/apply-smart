-- Titles in unmatched_titles that have since been linked to a standard title (Gemini matched them when a user asked
-- for them as a role). classifyWithGemini now clears these as it links them.
delete from unmatched_titles u using title_synonyms s where s.title = u.title;
