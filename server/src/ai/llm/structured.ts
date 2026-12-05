import { ThinkingLevel } from "@google/genai";
import { z } from "zod";
import type { Requester } from "./client/fairLine.js";
import { generateContent } from "./client/generate.js";

// The shape Gemini is asked for: a schema's input side, before any trimming or filtering it does.
export function responseJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
}

// A fixed seed with temperature 0, so the same request gets the same answer.
const GENERATION_SEED = 7;

export interface StructuredOptions {
  responseSchema?: z.ZodType; // the shape asked for, when it differs from what's validated
  requester?: Requester; // whose request it is, for its place in the line (fairLine.ts)
}

// Asks Gemini to output JSON matching whatever schema we input. The fallback model, when the first refuses, gets the
// same request and its answer the same validation.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  { responseSchema = schema, requester }: StructuredOptions = {},
): Promise<z.infer<T>> {
  const response = await generateContent(
    {
      contents,
      config: {
        systemInstruction,
        temperature: 0,
        seed: GENERATION_SEED,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: "application/json",
        responseJsonSchema: responseJsonSchema(responseSchema),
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
