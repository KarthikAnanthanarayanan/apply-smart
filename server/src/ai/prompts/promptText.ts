const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

// Input:
//   Senior Engineer
//   Sydney
// Output:
//   Senior Engineer Sydney
export function oneLine(text: string): string {
  return text.replace(LINE_BREAKS, " ");
}
