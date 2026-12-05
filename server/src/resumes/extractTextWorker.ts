import { parentPort } from "node:worker_threads";
import { extractText, type ResumeFormat } from "./extractText.js";
import { errorMessage } from "../shared/errors.js";

// A reader thread kept by extractTextIsolated's pool, which caps its memory and each file's time: it reads one file
// per message and answers with its text or why it couldn't.
parentPort!.on("message", ({ bytes, format }: { bytes: Uint8Array; format: ResumeFormat }) => {
  extractText(bytes, format).then(
    (text) => parentPort!.postMessage({ ok: true, text }),
    (err: unknown) => parentPort!.postMessage({ ok: false, reason: errorMessage(err) }),
  );
});
