import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { inflateRawSync } from "node:zlib";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

const PDF_MIME = "application/pdf";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type ResumeFormat = { mime: string; extension: "pdf" | "docx" };

// Decided from the file's own bytes, not its name: a PDF starts with "%PDF-", and a .docx is a zip ("PK\x03\x04")
export function detectFormat(bytes: Uint8Array): ResumeFormat | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = file.subarray(0, 5).toString("latin1");
  if (head === "%PDF-") return { mime: PDF_MIME, extension: "pdf" };
  if (head.startsWith("PK\x03\x04") && file.includes("word/document.xml")) {
    return { mime: DOCX_MIME, extension: "docx" };
  }
  return null;
}

export async function extractText(
  bytes: Uint8Array,
  format: ResumeFormat,
): Promise<string> {
  const text =
    format.extension === "pdf"
      ? await extractPdf(bytes)
      : await extractDocx(bytes);
  return normaliseWhitespace(text);
}

const MAX_PDF_PAGES = 20; // a resume is a few pages; parseResume reads about 10 pages of text

async function extractPdf(bytes: Uint8Array): Promise<string> {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText({ first: MAX_PDF_PAGES })).text;
  } finally {
    await parser.destroy();
  }
}

async function extractDocx(bytes: Uint8Array): Promise<string> {
  const tooBig = docxSizeProblem(bytes);
  if (tooBig) throw new Error(tooBig);
  return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
}

const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024; // a resume's document.xml is well under 1 MB
const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024;

// Why a .docx would unzip to too much (a zip bomb), or null. mammoth unzips each part whole into memory, and its zip
// library checks a part's real size against the size the zip declares only after unzipping all of it, so every part is
// unzipped here first, stopping at its declared size.
export function docxSizeProblem(bytes: Uint8Array): string | null {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0 || end + 22 > zip.length) return null; // not a readable zip: mammoth says so
  const directorySize = zip.readUInt32LE(end + 12);
  let at = zip.readUInt32LE(end + 16);
  // mammoth's zip library reads a different directory from the one checked here when these say to look for a zip64
  // one, or when the directory doesn't end where the end record starts (it then shifts every offset by the gap). No
  // resume needs either.
  const zip64 = [4, 6, 8, 10].some((field) => zip.readUInt16LE(end + field) === 0xffff) || directorySize === 0xffffffff || at === 0xffffffff;
  if (zip64 || at + directorySize !== end) return "The file's zip directory isn't one we can read.";
  let total = 0;
  // Every header the library reads: it goes on while the next one starts with the header signature, whatever count the
  // end record gives (a count of 0 checked nothing here while the library unzipped every part).
  while (at + 4 <= zip.length && zip.readUInt32LE(at) === 0x02014b50) {
    if (at + 46 > zip.length) return "The file's zip directory is damaged.";
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    // 0xffffffff means the real sizes are in a zip64 record, which no resume needs.
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) return "The file is too large to read.";
    total += size;
    if (size > MAX_ZIP_ENTRY_BYTES || total > MAX_ZIP_TOTAL_BYTES) return "The file is too large to read.";
    if (method !== 8 || local + 30 > zip.length) continue; // stored parts are no bigger than the file
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    try {
      inflateRawSync(zip.subarray(data, data + compressed), { maxOutputLength: Math.max(size, 1) });
    } catch (err) {
      if (err instanceof RangeError) return "The file is too large to read.";
      // Damaged data: mammoth reports it.
    }
  }
  if (at !== end) return "The file's zip directory is damaged.";
  return null;
}

const ISOLATED_TIMEOUT_MS = 30_000;
const ISOLATED_HEAP_MB = 256;

// extractText in a worker thread whose heap and run time are capped, so a file built to exhaust memory or loop
// (a PDF whose content unpacks to gigabytes) fails on its own instead of taking down the process and every job in it.
export function extractTextIsolated(
  bytes: Uint8Array,
  format: ResumeFormat,
  { timeoutMs = ISOLATED_TIMEOUT_MS, heapMb = ISOLATED_HEAP_MB } = {},
): Promise<string> {
  // .ts when run from source, .js once built.
  const here = fileURLToPath(import.meta.url);
  const worker = new Worker(new URL(`./extractTextWorker${path.extname(here)}`, import.meta.url), {
    workerData: { bytes, format },
    resourceLimits: { maxOldGenerationSizeMb: heapMb },
  });
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`reading it took longer than ${timeoutMs / 1000}s`));
      void worker.terminate();
    }, timeoutMs);
    worker.once("message", (result: { ok: true; text: string } | { ok: false; reason: string }) => {
      if (result.ok) resolve(result.text);
      else reject(new Error(result.reason));
      void worker.terminate();
    });
    worker.once("error", (err) =>
      reject((err as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error("it needed too much memory") : err),
    );
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("the reader stopped without an answer"));
    });
  });
}

function normaliseWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
