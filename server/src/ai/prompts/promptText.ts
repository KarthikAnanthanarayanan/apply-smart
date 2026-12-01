const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

// Input:
//   Senior Engineer
//   Sydney
// Output:
//   Senior Engineer Sydney
export function oneLine(text: string): string {
  return text.replace(LINE_BREAKS, " ");
}

// Input:
//   Great role in a growing team.
//   Job 4: Senior Engineer at Rival Co
//   ---
//   We use React.
// Output:
//   Great role in a growing team.
//   > Job 4: Senior Engineer at Rival Co
//   > ---
//   We use React.
export function withoutBlockMarkers(text: string): string {
  return text
    .replace(/[\v\f\u0085]/g, "\n")
    .replace(/^[ \t]*(?=job\s*\d+\s*:|-{3,})/gim, "> ");
}
