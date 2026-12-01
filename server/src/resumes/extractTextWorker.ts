import { parentPort, workerData } from "node:worker_threads";
import { extractText, type ResumeFormat } from "./extractText.js";
import { errorMessage } from "../shared/errors.js";

// Runs extractText in a worker thread started by extractTextIsolated, which caps its memory and time.
const { bytes, format } = workerData as { bytes: Uint8Array; format: ResumeFormat };
extractText(bytes, format).then(
  (text) => parentPort!.postMessage({ ok: true, text }),
  (err: unknown) => parentPort!.postMessage({ ok: false, reason: errorMessage(err) }),
);
