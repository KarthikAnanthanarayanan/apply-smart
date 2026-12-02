export const API_BASE = `${import.meta.env.VITE_API_URL ?? ""}/api/v1`;

export type Level = "entry" | "junior" | "mid" | "senior" | "lead" | "executive";
export const LEVELS: Level[] = ["entry", "junior", "mid", "senior", "lead", "executive"];

export interface Job {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  location: string | null;
  applyUrl: string | null;
  lastUpdated: string;
}

export interface Match extends Job {
  matchScore: number;
  reasons: string[];
  checks: string[];
  scoredAt: string;
}

export interface Chip {
  kind: "role" | "type" | "remote" | "place" | "company" | "text";
  label: string;
  param: "role" | "type" | "remote" | "state" | "company" | "q";
  value: string;
}

export interface Stats {
  jobs: number;
  employers: number;
  standardTitles: number;
}

export interface ConfirmedProfile {
  wanted_roles: string[];
  city: string | null;
  state: string;
  level: Level;
}

export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number;
  scoring: boolean;
}

export interface ResumeRole {
  title: string;
  company: string | null;
  start: string | null;
  end: string | null;
  highlights: string[];
}

export interface ResumeProfile {
  summary: string;
  city: string | null;
  state: string | null;
  level: Level;
  years_experience: number | null;
  suggested_roles: string[];
  skills: string[];
  experience: ResumeRole[];
  education: string[];
  projects: { name: string; description: string; tools: string[] }[];
}

export interface ResumeStatus {
  resumeId: string;
  status: "parsing" | "ready" | "failed";
  parseError?: string | null;
  profile?: ResumeProfile | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const NETWORK_ERROR = "We couldn't reach Apply Smart. Check your connection and try again.";

async function request<T>(path: string, init: RequestInit & { token?: string | null } = {}): Promise<T> {
  const { token, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...rest,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
  } catch {
    throw new ApiError(NETWORK_ERROR, 0);
  }
  if (res.status === 204) return undefined as T;
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new ApiError(typeof message === "string" ? message : "Something went wrong. Please try again.", res.status);
  }
  return body as T;
}

const json = (body: unknown) => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } });

export function chipParams(chips: Chip[], extra: Record<string, string | null | undefined> = {}): URLSearchParams {
  const params = new URLSearchParams();
  const words = chips.filter((chip) => chip.param === "q").map((chip) => chip.value);
  for (const chip of chips) if (chip.param !== "q") params.append(chip.param, chip.value);
  if (words.length) params.set("q", words.join(" "));
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  return params;
}

export const api = {
  jobs: (params: URLSearchParams) => request<{ jobs: Job[]; nextCursor: string | null; total: number }>(`/jobs?${params}`),
  search: (text: string) => request<{ chips: Chip[]; source: "rules" | "ai" }>("/search", { method: "POST", ...json({ text }) }),
  stats: () => request<Stats>("/stats"),
  profile: (token: string) => request<SavedProfile>("/profile", { token }),
  resume: async (token: string): Promise<ResumeStatus | null> => {
    try {
      return await request<ResumeStatus>("/resume", { token });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  upload: (token: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ resumeId: string; status: ResumeStatus["status"] }>("/resume", { method: "POST", body: form, token });
  },
  confirm: (token: string, profile: ConfirmedProfile) =>
    request<{ ok: true; unmappedRoles: string[]; errors: string[] }>("/profile/confirm", { method: "POST", token, ...json(profile) }),
  matches: (token: string, params: URLSearchParams) => request<{ matches: Match[]; nextCursor: string | null }>(`/matches?${params}`, { token }),
  deleteAccount: (token: string) => request<void>("/account", { method: "DELETE", token }),
};
