import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

export const PDF_MIME = "application/pdf";
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type ResumeFormat = { mime: string; extension: "pdf" | "docx" };

// Decided from the file's own bytes, not its name: a PDF starts with "%PDF-", and a .docx is a zip ("PK\x03\x04")
// holding word/document.xml. Spreadsheets and slide decks are zips too, but hold xl/ and ppt/ instead, and zip
// entry names are stored uncompressed, so they can be searched for.
export function detectFormat(bytes: Uint8Array): ResumeFormat | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = file.subarray(0, 5).toString("latin1");
  if (head === "%PDF-") return { mime: PDF_MIME, extension: "pdf" };
  if (head.startsWith("PK\x03\x04") && file.includes("word/document.xml")) {
    return { mime: DOCX_MIME, extension: "docx" };
  }
  return null;
}

export async function extractText(bytes: Uint8Array, format: ResumeFormat): Promise<string> {
  const text = format.extension === "pdf" ? await extractPdf(bytes) : await extractDocx(bytes);
  return normaliseWhitespace(text);
}

async function extractPdf(bytes: Uint8Array): Promise<string> {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

async function extractDocx(bytes: Uint8Array): Promise<string> {
  return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
}

export function normaliseWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
