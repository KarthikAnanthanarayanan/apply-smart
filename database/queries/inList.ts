const MAX_VALUES = 100;
// Of a batch's in.(...) list once URL-encoded. Requests whose URL passed about 12 KB were refused before reaching the
// database, and 100 long Workday job ids or non-Latin titles came to more than that.
const MAX_ENCODED_CHARS = 4_000;

// A PostgREST in.(...) list that matches each value exactly, for .filter(column, "in", inList(values)). supabase-js's
// .in() wraps a value holding a comma or bracket in double quotes without escaping the double quotes and backslashes
// inside it, so a title like '"lead engineer - melbourne, vic"' silently matched nothing.
export function inList(values: readonly string[]): string {
  return `(${values.map(quote).join(",")})`;
}

function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

// values split into batches small enough for one request's in.(...) list: at most MAX_VALUES values, and at most
// MAX_ENCODED_CHARS once URL-encoded (a single longer value goes alone).
export function inListBatches(values: readonly string[], maxValues = MAX_VALUES, maxChars = MAX_ENCODED_CHARS): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let chars = 0;
  for (const value of values) {
    const size = encodeURIComponent(quote(value)).length + 3; // and its encoded comma
    if (batch.length > 0 && (batch.length >= maxValues || chars + size > maxChars)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(value);
    chars += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}
