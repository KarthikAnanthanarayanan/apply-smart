import { config } from "../lib/config";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
  }
}

const NETWORK_ERROR = "We couldn’t reach Apply Smart. Check your connection and try again.";
const UNKNOWN_ERROR = "Something went wrong. Please try again.";

type RequestOptions = RequestInit & { token?: string | null };

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { token, headers, ...rest } = options;
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  let res: Response;
  try {
    res = await fetch(`${config.apiBase}${path}`, { ...rest, headers: { ...auth, ...(headers as Record<string, string> | undefined) } });
  } catch {
    throw new ApiError(NETWORK_ERROR, 0);
  }
  if (res.status === 204) return undefined as T;
  const body = await readJson(res);
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    const retryAfter = Number(res.headers.get("retry-after"));
    const retryAfterSeconds = res.status === 429 && retryAfter > 0 ? Math.ceil(retryAfter) : null;
    throw new ApiError(typeof message === "string" ? message : UNKNOWN_ERROR, res.status, retryAfterSeconds);
  }
  return body as T;
}

export function jsonBody(body: unknown) {
  return { body: JSON.stringify(body), headers: { "content-type": "application/json" } };
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return UNKNOWN_ERROR;
}
