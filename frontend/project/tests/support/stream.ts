// A response body that arrives in the chunks given, one per read; "drop" breaks it as a lost connection would.
export function streamOf(chunks: (string | "drop")[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      const next = chunks[i++];
      if (next === undefined) controller.close();
      else if (next === "drop") controller.error(new TypeError("network error"));
      else controller.enqueue(encoder.encode(next));
    },
  });
}

export const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
