import type { z } from "zod";

// An error's message, with its cause's when it has one ("fetch failed (getaddrinfo ENOTFOUND ...)").
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
  return `${err.message}${cause}`;
}

// Every problem Zod found with an input, for the user.
export function validationMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join("; ");
}
