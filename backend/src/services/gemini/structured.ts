import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { z } from "zod";

let client: GoogleGenAI | undefined;

// Asks Gemini for JSON matching responseSchema and validates the answer with schema, so callers get typed data or a
// throw. They differ when the caller checks parts of the answer itself: Gemini is asked for a list of scores, but
// the list is validated loosely so one bad item can be dropped rather than failing the whole answer.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  responseSchema: z.ZodType = schema,
): Promise<z.infer<T>> {
  const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    throw new Error("GEMINI_API_KEY and GEMINI_MODEL must be set");
  }
  client ??= new GoogleGenAI({ apiKey: GEMINI_API_KEY });

  const response = await client.models.generateContent({
    model: GEMINI_MODEL,
    contents,
    config: {
      systemInstruction,
      temperature: 0,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: "application/json",
      responseJsonSchema: z.toJSONSchema(responseSchema, { target: "draft-2020-12" }),
    },
  });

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
