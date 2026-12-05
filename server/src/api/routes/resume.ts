import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { rateLimit } from "../middleware/rateLimit.js";
import { FILE_TOO_LARGE, MAX_FILE_BYTES } from "../../resumes/uploadResume.js";
import type { ApiDeps, ApiEnv } from "../types.js";
import { validationMessage } from "../../shared/errors.js";

const MULTIPART_OVERHEAD_BYTES = 64 * 1024; // the form's boundaries and headers around the file

const UploadSchema = z.object({
  file: z.instanceof(File, {
    message: 'Upload the resume as multipart form data in the "file" field.',
  }),
});

export function resumeRoutes(deps: ApiDeps): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  // gets the user's latest resume and how far its parsing has got; the frontend polls it while parsing. A failed parse
  // carries no reason: the page asks for the resume again, whatever went wrong.
  const statusRate = rateLimit({ name: "resume status", limit: 120, windowMs: 60_000 });
  routes.get("/resume", statusRate, async (c) => {
    const resume = await deps.loadResumeStatus(c.get("userId")); // load resume
    if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
    return c.json({
      resumeId: resume.resumeId,
      status: resume.status,
      ...(resume.status === "ready" ? { profile: resume.profile } : {}),
      fileName: resume.fileName,
    });
  });

  // Stops reading a body far past the size limit; uploadResume checks the file's own size and type.
  const uploadLimit = bodyLimit({
    maxSize: MAX_FILE_BYTES + MULTIPART_OVERHEAD_BYTES,
    onError: (c) => c.json({ error: FILE_TOO_LARGE }, 400),
  });

  // Each upload is stored and parsed by Gemini.
  const uploadRate = rateLimit({
    name: "upload",
    limit: 10,
    windowMs: 60 * 60_000,
  });

  // uploads a new resume, stores it and queues it for parsing.
  routes.post("/resume", uploadRate, uploadLimit, async (c) => {
    let form: unknown;
    try {
      form = await c.req.parseBody();
    } catch {
      form = {};
    }
    const parsed = UploadSchema.safeParse(form);
    if (!parsed.success) return c.json({ error: validationMessage(parsed.error) }, 400);
    const bytes = new Uint8Array(await parsed.data.file.arrayBuffer());
    const result = await deps.uploadResume(c.get("userId"), bytes, parsed.data.file.name);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json({ resumeId: result.resumeId, status: result.status });
  });

  return routes;
}
