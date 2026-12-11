// What Postgres's \s matches in Supabase's database (ICU locale en-US): JavaScript's \s less U+FEFF, plus the
// separators U+001C to U+001F and U+0085, so both sides give a title the same key.
const SPACES = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// A title as every lookup keys it: lower case, trimmed, each run of whitespace one space, as
// lower(regexp_replace(trim(title), '\s+', ' ', 'g')) does in the database, whose trim takes off spaces only.
export function normaliseTitle(title: string): string {
  return title
    .replace(/^ +| +$/g, "")
    .replace(SPACES, " ")
    .toLowerCase();
}
