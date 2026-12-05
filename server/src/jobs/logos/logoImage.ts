import { createHash } from "node:crypto";
import sharp, { type Metadata, type Sharp } from "sharp";

// A site icon made into the logo a card shows: 96x96 WebP on white. Too small (under 64px across), too far from square
// (wider or taller than 1.25 to 1) and icons that show (almost) nothing on white (a white mark on a clear background, a
// faint grey circle) are refused.

export const LOGO_SIZE = 96;
export const MIN_ICON_SIZE = 64;
const MIN_ASPECT = 0.8;
const MAX_ASPECT = 1.25;
const VECTOR_RENDER = 2 * LOGO_SIZE; // a vector icon is drawn this big before it's shrunk, so it stays sharp
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };

export type Logo = { webp: Buffer; width: number; hash: string } | { refused: string };

export async function makeLogo(bytes: Buffer): Promise<Logo> {
  if (bytes.length === 0) return { refused: "not an image" };
  const input = isIco(bytes) ? icoImage(bytes) : { image: sharp(bytes, { failOn: "error" }), vector: isSvg(bytes) };
  if (!input) return { refused: "an icon file with no usable image" };
  let image = input.image;
  let meta: Metadata;
  try {
    meta = await image.metadata();
  } catch {
    return { refused: "not an image" };
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width === 0 || height === 0) return { refused: "not an image" };
  const aspect = width / height;
  if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) return { refused: `${width}x${height} isn't square enough` };
  const vector = input.vector || meta.format === "svg";
  if (!vector && Math.min(width, height) < MIN_ICON_SIZE) return { refused: `${width}x${height} is too small` };
  if (vector) image = sharp(bytes, { density: Math.min(2400, Math.max(72, (72 * VECTOR_RENDER) / Math.max(width, height))) });

  try {
    const flat = await image
      .flatten({ background: WHITE })
      .resize(LOGO_SIZE, LOGO_SIZE, { fit: "contain", background: WHITE })
      .removeAlpha()
      .raw()
      .toBuffer();
    const blank = blankReason(flat);
    if (blank) return { refused: blank };
    const webp = await sharp(flat, { raw: { width: LOGO_SIZE, height: LOGO_SIZE, channels: 3 } })
      .webp({ quality: 90, effort: 6 })
      .toBuffer();
    const hash = createHash("sha256").update(webp).digest("hex").slice(0, 12);
    return { webp, width: vector ? VECTOR_RENDER : width, hash };
  } catch {
    return { refused: "not an image" };
  }
}

// Why a 96x96 logo (RGB pixels) shows nothing: under 2% of it is ink (a pixel at least INK below white in some
// colour), as a faint grey circle or a white mark is; or it's one flat colour (every channel varies by under 4).
const INK = 48;
const MIN_INK_SHARE = 0.02;

export function blankReason(rgb: Buffer): string | null {
  const pixels = rgb.length / 3;
  let ink = 0;
  const sum = [0, 0, 0];
  const squares = [0, 0, 0];
  for (let i = 0; i < rgb.length; i += 3) {
    if (Math.min(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!) <= 255 - INK) ink++;
    for (let c = 0; c < 3; c++) {
      sum[c]! += rgb[i + c]!;
      squares[c]! += rgb[i + c]! ** 2;
    }
  }
  if (ink < MIN_INK_SHARE * pixels) return "almost nothing on white";
  const flat = sum.every((total, c) => Math.sqrt(Math.max(0, squares[c]! / pixels - (total / pixels) ** 2)) < 4);
  return flat ? "one flat colour" : null;
}

function isSvg(bytes: Buffer): boolean {
  const start = bytes.subarray(0, 1000).toString("utf8").trimStart().toLowerCase();
  return start.startsWith("<svg") || (start.startsWith("<?xml") && start.includes("<svg"));
}

function isIco(bytes: Buffer): boolean {
  return bytes.length > 22 && bytes.readUInt16LE(0) === 0 && bytes.readUInt16LE(2) === 1 && bytes.readUInt16LE(4) > 0;
}

// The largest image in an .ico file: a PNG as it is, or a 32-bit bitmap read into pixels. Older bitmaps (a palette or
// 24 bits with a mask) come in sizes far under 64px, so they're not read.
function icoImage(bytes: Buffer): { image: Sharp; vector: false } | null {
  const count = bytes.readUInt16LE(4);
  let best: { size: number; offset: number; length: number } | null = null;
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    if (entry + 16 > bytes.length) break;
    const size = bytes[entry] || 256;
    const length = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    if (offset + length > bytes.length) continue;
    if (!best || size > best.size) best = { size, offset, length };
  }
  if (!best) return null;
  const data = bytes.subarray(best.offset, best.offset + best.length);
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { image: sharp(data, { failOn: "error" }), vector: false };
  }
  if (data.length < 40 || data.readUInt32LE(0) < 40 || data.readUInt16LE(14) !== 32) return null;
  const width = data.readInt32LE(4);
  const height = data.readInt32LE(8) / 2; // the bitmap's height counts its mask too
  const pixels = data.subarray(data.readUInt32LE(0));
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return null;
  // Rows bottom to top, each pixel blue, green, red, alpha.
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = ((height - 1 - y) * width + x) * 4;
      const to = (y * width + x) * 4;
      rgba[to] = pixels[from + 2]!;
      rgba[to + 1] = pixels[from + 1]!;
      rgba[to + 2] = pixels[from]!;
      rgba[to + 3] = pixels[from + 3]!;
    }
  }
  return { image: sharp(rgba, { raw: { width, height, channels: 4 } }), vector: false };
}
