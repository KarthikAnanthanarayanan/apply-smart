import { ThinkingLevel } from "@google/genai";
import { z } from "zod";
import type { Requester } from "./client/fairLine.js";
import { generateContent } from "./client/generate.js";

// Asks Gemini to output JSON matching whatever schema we input. The fallback model, when the first refuses, gets the
// same request and its answer the same validation.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  { requester }: { requester?: Requester } = {}, // whose request it is, for its place in the line (fairLine.ts)
): Promise<z.infer<T>> {
  const response = await generateContent(
    {
      contents,
      config: {
        systemInstruction,
        temperature: 0,
        seed: 7, // fixed, with temperature 0, so the same request gets the same answer
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: "application/json",
        // The schema's input side, before any trimming or filtering it does.
        responseJsonSchema: z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }),
      },
    },
    requester,
  );

  let json: unknown;
  try {
    json = JSON.parse(response.text ?? "");
  } catch {
    throw new Error(`Gemini returned invalid JSON (finish reason ${response.candidates?.[0]?.finishReason})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Gemini's answer failed validation: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
