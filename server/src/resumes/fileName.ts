// A resume's file is stored as <user id>/<the name it was uploaded under>, so its path carries its name (resumes has no
// other column for it). Storage takes only some characters in a key: every other one is written as its UTF-8 bytes,
// each =XX, and "=" itself as =3D, so "Résumé.pdf" is stored as "R=C3=A9sum=C3=A9.pdf". Migration 0097 encodes the
// names stored before it the same way.

const KEPT = /^[A-Za-z0-9 ._()!'&@,;$-]$/;
const MAX_KEY_PART = 255; // a key's last part can be no longer

// The name the file was uploaded under, without a folder, on one line and at most 255 characters; null when it has none.
export function cleanFileName(name: string | null): string | null {
  const base = name
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return base ? base.slice(0, 255) : null;
}

// Where an upload's file is stored: its name, or resume.<extension> when it came without one (or with only dots).
export function resumeFilePath(userId: string, fileName: string | null, extension: string): string {
  const encoded = encodeName(cleanFileName(fileName) ?? "");
  return `${userId}/${/^\.*$/.test(encoded) ? `resume.${extension}` : encoded}`;
}

// The name a resume was uploaded under, from its file's path; null when it had none.
export function fileNameOf(filePath: string): string | null {
  const name = filePath.slice(filePath.indexOf("/") + 1);
  if (!name) return null;
  return name.replace(/(?:=[0-9A-F]{2})+/g, (run) => Buffer.from(run.replaceAll("=", ""), "hex").toString("utf8"));
}

function encodeName(name: string): string {
  let encoded = "";
  for (const char of name) {
    const part = KEPT.test(char)
      ? char
      : [...Buffer.from(char, "utf8")].map((byte) => `=${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
    if (encoded.length + part.length > MAX_KEY_PART) break;
    encoded += part;
  }
  return encoded;
}
