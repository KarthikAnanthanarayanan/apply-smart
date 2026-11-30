import {
  ThinkingLevel,
  type GenerateContentConfig,
  type GenerateContentResponse,
} from "@google/genai";
import { z } from "zod";
import { generateContent } from "./client.js";

// Asks Gemini to output JSON matching whatever schema we input.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  responseSchema: z.ZodType = schema,
): Promise<z.infer<T>> {
  const response = await generateContent({
    contents,
    config: structuredConfig(systemInstruction, responseSchema),
  });
  return parseStructured(schema, response);
}

// The same request for the Batch API, whose answers go through parseStructured.
export function structuredConfig(
  systemInstruction: string,
  responseSchema: z.ZodType,
): GenerateContentConfig {
  return {
    systemInstruction,
    temperature: 0,
    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    responseMimeType: "application/json",
    responseJsonSchema: z.toJSONSchema(responseSchema, {
      target: "draft-2020-12",
    }),
  };
}

export function parseStructured<T extends z.ZodType>(
  schema: T,
  response: GenerateContentResponse,
): z.infer<T> {
  let json: unknown;
  try {
    json = JSON.parse(response.text ?? "");
  } catch {
    throw new Error(
      `Gemini returned invalid JSON (finish reason ${response.candidates?.[0]?.finishReason})`,
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Gemini's answer failed validation: ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}
